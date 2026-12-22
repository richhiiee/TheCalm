package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

const fakeApp = "123456789012345678"

func sample() playback {
	return playback{Slug: "better-call-saul", Season: 2, Episode: 5, Position: 100, Duration: 2700, Rate: 1.25, Phase: "playing"}
}

func TestProgressAndSeekClocks(t *testing.T) {
	p := sample()
	now := time.Unix(1910000000, 0)
	a := p.activity(now, now.Add(4*time.Second))
	if a["type"] != 3 || a["status_display_type"] != 2 || a["details"] != "Watching Better Call Saul" || a["state"] != "S02E05 · 1:45 / 45:00" {
		t.Fatal(a)
	}
	if art := a["assets"].(event); len(art) != 2 || art["large_image"] != "calmskip" || art["large_text"] != "CalmSkip" {
		t.Fatal("missing or unexpected Rich Presence artwork", art)
	}
	ts := a["timestamps"].(event)
	if ts["start"] != now.Unix()-80 || ts["end"] != now.Unix()+2080 {
		t.Fatal(ts)
	}
	p.Position = 3700
	p.Duration = 7200
	p.Phase = "paused"
	a = p.activity(now, now.Add(time.Minute))
	if a["timestamps"] != nil || a["state"] != "S02E05 · Paused · 1:01:40 / 2:00:00" {
		t.Fatal(a)
	}
	p.Phase = "buffering"
	a = p.activity(now, now)
	if a["timestamps"] != nil || !strings.HasPrefix(a["state"].(string), "S02E05 · Buffering") {
		t.Fatal(a)
	}
}

func TestMemberListFollowsTheShow(t *testing.T) {
	now := time.Unix(1910000000, 0)
	p := sample()
	p.Slug, p.Season, p.Episode = "prison-break", 3, 4
	for _, phase := range []string{"playing", "paused", "buffering"} {
		p.Phase = phase
		a := p.activity(now, now)
		if a["details"] != "Watching Prison Break" || a["status_display_type"] != 2 || !strings.HasPrefix(a["state"].(string), "S03E04 · ") {
			t.Fatalf("wrong activity for %s: %v", phase, a)
		}
	}
	p.Slug = strings.Repeat("a", 200)
	a := p.activity(now, now)
	if text := a["details"].(string); len(text) != 128 || !strings.HasPrefix(text, "Watching A") || !strings.HasSuffix(text, "...") {
		t.Fatal("invalid compact status length")
	}
}

func TestUntrustedPlayback(t *testing.T) {
	for _, slug := range []string{"", "https://example.org/file?token=private", "abc\r\n", "private/access", strings.Repeat("a", 201), "episode--name"} {
		p := sample()
		p.Slug = slug
		if p.valid() {
			t.Fatal("invalid slug accepted")
		}
	}
	for _, test := range []func(*playback){func(p *playback) { p.Rate = 0 }, func(p *playback) { p.Duration = 1 }, func(p *playback) { p.Position = p.Duration }, func(p *playback) { p.Phase = "rewinding" }, func(p *playback) { p.Episode = -1 }} {
		p := sample()
		test(&p)
		if p.valid() {
			t.Fatal("invalid progress accepted")
		}
	}
	for _, id := range []string{"", "not a public app id", strings.Repeat("9", 20), "012345678901234567"} {
		if runDiscord(t.Context(), id, nil, nil, nil) != "app" {
			t.Fatal("invalid app id accepted")
		}
	}
}

func TestMessageFramingAndBounds(t *testing.T) {
	for _, data := range [][]byte{{}, {1, 2, 3}, {255, 255, 255, 255}, {2, 0, 0, 0, 1}, {1, 0, 0, 0, 1}} {
		if _, err := readRequest(bytes.NewReader(data)); err == nil {
			t.Fatal("invalid frame accepted")
		}
	}
	var b bytes.Buffer
	raw := []byte("{\"type\":\"discover\"}")
	binary.Write(&b, binary.LittleEndian, uint32(len(raw)))
	b.Write(raw)
	if req, err := readRequest(&b); err != nil || req.Type != "discover" || req.Index != -1 {
		t.Fatal("invalid default receiver index")
	}
	if err := writeMedia(&b, request{Type: "audio", At: 42, Data: []byte{1, 2, 3, 4}}); err != nil {
		t.Fatal(err)
	}
	if len(b.Bytes()) != 17 || b.Bytes()[0] != 2 || binary.LittleEndian.Uint64(b.Bytes()[5:]) != 42 {
		t.Fatal("bad media frame")
	}
	for _, bad := range []request{{Type: "audio", At: 42, Data: []byte{1, 2}}, {Type: "video", At: 42, Data: make([]byte, 2<<20+1)}, {Type: "command", At: 42, Data: []byte{1}}} {
		if writeMedia(io.Discard, bad) == nil {
			t.Fatal("invalid media accepted")
		}
	}
	if _, err := readRPC(bytes.NewReader([]byte{1, 0, 0, 0, 255, 255, 255, 255})); err == nil {
		t.Fatal("oversized RPC accepted")
	}
}

func TestLocalReceiversOnly(t *testing.T) {
	d := receiver{ID: "02:01:00:00:00:00", Port: 7000}
	for _, ip := range []string{"127.0.0.1", "8.8.8.8", "::1", "thecalm.site", "", "239.255.255.250", "https://tv.test/"} {
		d.IP = ip
		if d.valid() {
			t.Fatalf("should reject %s", ip)
		}
	}
	for _, ip := range []string{"192.168.0.20", "10.1.0.1", "172.16.10.10", "fe80::1234%8", "fd00::12"} {
		d.IP = ip
		if !d.valid() {
			t.Fatalf("unexpected rejection of %s", ip)
		}
	}
	d.ID = "-other-option"
	if d.valid() || receiverName("\x00Lab\r\n TV") != "Lab TV" {
		t.Fatal("invalid discovery fields accepted")
	}
}

func TestRegistrationOrigin(t *testing.T) {
	if unpackedID("c:\\CalmSkip\\extension") != unpackedID("C:\\CalmSkip\\extension") {
		t.Fatal("drive normalization failed")
	}
	for _, s := range []string{"", "chrome-extension://*/", "https://thecalm.site/", "chrome-extension://" + storeID + "/path"} {
		if extensionOrigin.MatchString(s) {
			t.Fatal("invalid origin")
		}
	}
	if !extensionOrigin.MatchString("chrome-extension://" + storeID + "/") {
		t.Fatal("bad store ID")
	}
}

// Each test runs on virtual time with two in-memory endpoints. This checks
// real IPC framing without opening a local Discord installation.
func TestDiscordLifecycle(t *testing.T) {
	for _, scenario := range []string{"coalesce", "idle", "pause", "clear", "reject", "disconnect"} {
		t.Run(scenario, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				client, server := net.Pipe()
				defer server.Close()
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				messages := make(chan request, 8)
				events := make(chan event, 8)
				result := make(chan string, 1)
				go func() {
					result <- runDiscord(ctx, fakeApp, messages, func(e event) error { events <- e; return nil }, func(context.Context) (net.Conn, error) { return client, nil })
				}()
				read := func(op uint32) []byte {
					t.Helper()
					f, err := readRPC(server)
					if err != nil || f.op != op {
						t.Fatalf("wrong IPC opcode %d, error %v", f.op, err)
					}
					return f.body
				}
				hello := read(0)
				if !bytes.Contains(hello, []byte(fakeApp)) {
					t.Fatal("missing app ID")
				}
				if scenario == "reject" {
					writeRPC(server, 2, []byte("{}"))
					if <-result != "app" {
						t.Fatal("invalid ID not handled")
					}
					return
				}
				writeRPC(server, 1, []byte("{\"evt\":\"READY\",\"data\":{\"user\":\"not forwarded\"}}"))
				if v := <-events; v["type"] != "ready" || len(v) != 1 {
					t.Fatal(v)
				}
				writeRPC(server, 3, []byte("ping"))
				if string(read(4)) != "ping" {
					t.Fatal("missing PONG")
				}
				if scenario == "disconnect" {
					server.Close()
					if <-result != "discord" {
						t.Fatal("disconnect not detected")
					}
					return
				}
				activity := func(ack bool) event {
					t.Helper()
					var rpc struct {
						Cmd, Nonce string
						Args       struct{ Activity event }
					}
					if json.Unmarshal(read(1), &rpc) != nil || rpc.Cmd != "SET_ACTIVITY" {
						t.Fatal("bad update")
					}
					if ack {
						body, _ := json.Marshal(event{"cmd": rpc.Cmd, "nonce": rpc.Nonce, "evt": nil})
						if writeRPC(server, 1, body) != nil {
							t.Fatal("ack failed")
						}
						if (<-events)["type"] != "presence" {
							t.Fatal("not acknowledged")
						}
					}
					return rpc.Args.Activity
				}
				p := sample()
				messages <- request{Type: "progress", Playback: &p}
				if a := activity(true); a["state"] != "S02E05 · 1:40 / 45:00" || a["status_display_type"] != float64(2) || a["details"] != "Watching Better Call Saul" {
					t.Fatal(a)
				}
				switch scenario {
				case "idle":
					time.Sleep(51 * time.Second)
				case "pause":
					paused := sample()
					paused.Phase = "paused"
					messages <- request{Type: "progress", Playback: &paused}
					if a := activity(true); a["timestamps"] != nil {
						t.Fatal("clock running while paused")
					}
					time.Sleep(116 * time.Second)
				case "coalesce":
					for i := 0; i < 7; i++ {
						next := sample()
						next.Position = 120 + float64(i)
						messages <- request{Type: "progress", Playback: &next}
					}
					if a := activity(true); a["state"] != "S02E05 · 2:12 / 45:00" {
						t.Fatal(a)
					}
					cancel()
				case "clear":
					messages <- request{Type: "clear"}
					if a := activity(true); a != nil {
						t.Fatal("no clear on episode change")
					}
					cancel()
					if <-result != "" {
						t.Fatal("unexpected error")
					}
					return
				}
				if a := activity(false); a != nil {
					t.Fatal("activity should be cleared on exit")
				}
				code := <-result
				if scenario == "coalesce" && code != "" || scenario != "coalesce" && code != "idle" {
					t.Fatal(code)
				}
			})
		})
	}
}
