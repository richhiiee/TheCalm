package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Microsoft/go-winio"
)

var appIDPattern = regexp.MustCompile("^[1-9][0-9]{16,19}$")
var slugPattern = regexp.MustCompile("^[a-z0-9]+(-[a-z0-9]+)*$")

type playback struct {
	Slug                     string
	Season, Episode          int
	Position, Duration, Rate float64
	Phase                    string
}

func (p playback) valid() bool {
	return len(p.Slug) <= 200 && slugPattern.MatchString(p.Slug) &&
		p.Season >= 0 && p.Season <= 9999 && p.Episode > 0 && p.Episode <= 999999 &&
		p.Position >= 0 && p.Position < p.Duration && p.Duration > 60 && p.Duration <= 86400 &&
		p.Rate >= 0.0625 && p.Rate <= 16 &&
		(p.Phase == "paused" || p.Phase == "playing" || p.Phase == "buffering")
}

func clock(seconds float64) string {
	n := int(seconds)
	if n >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", n/3600, n%3600/60, n%60)
	}
	return fmt.Sprintf("%d:%02d", n/60, n%60)
}

func (p playback) activity(sample, now time.Time) event {
	parts := strings.Split(p.Slug, "-")
	for i, s := range parts {
		parts[i] = strings.ToUpper(s[:1]) + s[1:]
	}
	title := strings.Join(parts, " ")
	// The compact member row prints the selected field verbatim, with only
	// a TV icon for the activity type. Leave room for the literal prefix.
	const prefix = "Watching "
	if len(title) > 128-len(prefix) {
		title = strings.TrimSpace(title[:128-len(prefix)-3]) + "..."
	}
	// Watching (3) with Details (2) asks Discord to use the show in the
	// member list. The shared application identity and artwork stay the same.
	result := event{"type": 3, "status_display_type": 2, "details": prefix + title,
		"assets": event{"large_image": "calmskip", "large_text": "CalmSkip"}}
	pos := p.Position
	state := ""
	if p.Phase == "playing" {
		pos = math.Min(p.Duration, p.Position+now.Sub(sample).Seconds()*p.Rate)
		start := sample.UnixMilli() - int64(1000*p.Position/p.Rate)
		end := sample.UnixMilli() + int64(1000*(p.Duration-p.Position)/p.Rate)
		result["timestamps"] = event{"start": start / 1000, "end": (end + 999) / 1000}
	} else if p.Phase == "paused" {
		state = "Paused · "
	} else {
		state = "Buffering · "
	}
	result["state"] = fmt.Sprintf("S%02dE%02d · %s%s / %s", p.Season, p.Episode, state, clock(pos), clock(p.Duration))
	return result
}

type dialFunc func(context.Context) (net.Conn, error)

func dialDiscord(ctx context.Context) (net.Conn, error) {
	for i := 0; i < 10 && ctx.Err() == nil; i++ {
		probe, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
		conn, err := winio.DialPipeContext(probe, fmt.Sprintf("\\\\.\\pipe\\discord-ipc-%d", i))
		cancel()
		if err == nil {
			return conn, nil
		}
	}
	return nil, errors.New("Discord desktop unavailable")
}

func writeRPC(conn net.Conn, op uint32, data []byte) error {
	_ = conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	header := make([]byte, 8, 8+len(data))
	binary.LittleEndian.PutUint32(header, op)
	binary.LittleEndian.PutUint32(header[4:], uint32(len(data)))
	_, err := conn.Write(append(header, data...))
	return err
}

type rpcFrame struct {
	op   uint32
	body []byte
}

func readRPC(r io.Reader) (rpcFrame, error) {
	var header [2]uint32
	if err := binary.Read(r, binary.LittleEndian, &header); err != nil {
		return rpcFrame{}, err
	}
	if header[1] > 1<<20 {
		return rpcFrame{}, errors.New("oversized IPC frame")
	}
	frame := rpcFrame{header[0], make([]byte, header[1])}
	_, err := io.ReadFull(r, frame.body)
	return frame, err
}

func sendActivity(conn net.Conn, nonce int, activity event) error {
	data, err := json.Marshal(event{"cmd": "SET_ACTIVITY", "nonce": strconv.Itoa(nonce), "args": event{"pid": os.Getpid(), "activity": activity}})
	if err != nil {
		return err
	}
	return writeRPC(conn, 1, data)
}

// Only the public application ID and a narrow, locally constructed activity
// reach Discord. The READY body can contain account data: never return or log it.
func runDiscord(ctx context.Context, id string, requests <-chan request, emit sendEvent, dial dialFunc) string {
	if !appIDPattern.MatchString(id) {
		return "app"
	}
	if _, err := strconv.ParseUint(id, 10, 64); err != nil {
		return "app"
	}
	conn, err := dial(ctx)
	if err != nil {
		return "discord"
	}
	defer conn.Close()
	hello, _ := json.Marshal(event{"v": 1, "client_id": id})
	if writeRPC(conn, 0, hello) != nil {
		return "discord"
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	frames := make(chan rpcFrame, 2)
	go func() {
		defer close(frames)
		for {
			frame, err := readRPC(conn)
			if err != nil {
				return
			}
			select {
			case frames <- frame:
			case <-ctx.Done():
				return
			}
		}
	}()
	ready, active := false, false
	nonce := 0
	defer func() {
		if active {
			_ = sendActivity(conn, nonce+1, nil)
		}
	}()
	deadline := time.NewTimer(8 * time.Second)
	defer deadline.Stop()
	reply := time.NewTimer(time.Hour)
	reply.Stop()
	defer reply.Stop()
	limiter := time.NewTimer(time.Hour)
	limiter.Stop()
	defer limiter.Stop()
	var pending *playback
	var sampled, lastSent, idleSince time.Time
	var waiting string
	for {
		select {
		case <-ctx.Done():
			return ""
		case <-deadline.C:
			if !ready {
				return "app"
			}
			return "idle"
		case <-reply.C:
			return "discord"
		case f, ok := <-frames:
			if !ok || f.op == 2 {
				if !ready {
					return "app"
				}
				return "discord"
			}
			if f.op == 3 {
				if writeRPC(conn, 4, f.body) != nil {
					return "discord"
				}
				continue
			}
			if f.op != 1 {
				continue
			}
			var msg struct{ Evt, Cmd, Nonce string }
			if json.Unmarshal(f.body, &msg) != nil || msg.Evt == "ERROR" {
				if !ready {
					return "app"
				}
				return "rejected"
			}
			if !ready && msg.Evt == "READY" {
				ready = true
				deadline.Reset(90 * time.Second)
				if emit(event{"type": "ready"}) != nil {
					return ""
				}
			} else if ready && msg.Cmd == "SET_ACTIVITY" && msg.Nonce == strconv.Itoa(nonce) && waiting != "" {
				reply.Stop()
				if emit(event{"type": "presence", "phase": waiting}) != nil {
					return ""
				}
				waiting = ""
			}
		case msg := <-requests:
			if !ready {
				return "invalid"
			}
			if msg.Type == "clear" {
				limiter.Stop()
				pending = nil
				idleSince = time.Time{}
				if active {
					nonce++
					if sendActivity(conn, nonce, nil) != nil {
						return "discord"
					}
					waiting = "waiting"
					reply.Reset(8 * time.Second)
					active = false
				}
				deadline.Reset(90 * time.Second)
				continue
			}
			if msg.Type != "progress" || msg.Playback == nil || !msg.Playback.valid() {
				return "invalid"
			}
			if !active && msg.Playback.Phase != "playing" {
				// Playback can pause before the first coalesced update is sent.
				pending = nil
				limiter.Stop()
				continue
			}
			pending, sampled = msg.Playback, time.Now()
			if pending.Phase == "playing" {
				idleSince = time.Time{}
				deadline.Reset(50 * time.Second)
			} else {
				if idleSince.IsZero() {
					idleSince = sampled
				}
				deadline.Reset(time.Until(idleSince.Add(2 * time.Minute)))
			}
			// Coalesce seeks and player event bursts into the newest sample.
			limiter.Reset(time.Until(lastSent.Add(5 * time.Second)))
		case now := <-limiter.C:
			if pending == nil {
				continue
			}
			if waiting != "" {
				limiter.Reset(200 * time.Millisecond)
				continue
			}
			nonce++
			if sendActivity(conn, nonce, pending.activity(sampled, now)) != nil {
				return "discord"
			}
			active = true
			waiting = pending.Phase
			reply.Reset(8 * time.Second)
			lastSent = now
			pending = nil
		}
	}
}
