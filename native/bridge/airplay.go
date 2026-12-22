package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
)

type receiver struct {
	Name, IP, ID string
	Port         int
}

var receiverID = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9:._-]{1,95}$")

func (r receiver) valid() bool {
	ip, err := netip.ParseAddr(r.IP)
	return err == nil && (ip.IsPrivate() || ip.IsLinkLocalUnicast()) && !ip.IsLoopback() &&
		r.Port > 0 && r.Port <= 65535 && receiverID.MatchString(r.ID) && len(r.IP) <= 96
}

func receiverName(s string) string {
	out := make([]rune, 0, 64)
	for _, c := range s {
		if unicode.IsPrint(c) {
			out = append(out, c)
		}
		if len(out) == 64 {
			break
		}
	}
	if name := strings.TrimSpace(string(out)); name != "" {
		return name
	}
	return "AirPlay display"
}

func command(ctx context.Context, path string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	// Never inherit a developer's unrelated test/receiver password.
	cmd.Env = append(os.Environ(), "DOUBLETAKE_CODE=")
	cmd.WaitDelay = time.Second
	cmd.Stderr = io.Discard
	return cmd
}

func discover(ctx context.Context, path string) ([]receiver, error) {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	data, err := command(ctx, path, "--calmskip-devices").Output()
	if err != nil {
		return nil, err
	}
	var devices []receiver
	if err := json.Unmarshal(data, &devices); err != nil {
		return nil, err
	}
	valid := make([]receiver, 0, len(devices))
	for _, device := range devices {
		if device.valid() {
			device.Name = receiverName(device.Name)
			valid = append(valid, device)
		}
	}
	return valid, nil
}

func runAirPlay(ctx context.Context, input <-chan request, emit sendEvent, path string) string {
	devices, err := discover(ctx, path)
	if err != nil {
		return "discovery"
	}
	// The extension can choose only an index into this process's discovery.
	// No arbitrary IP, executable, media URL or command line is accepted.
	names := make([]string, len(devices))
	for i, d := range devices {
		names[i] = d.Name
	}
	if emit(event{"type": "devices", "names": names}) != nil {
		return ""
	}
	select {
	case <-ctx.Done():
		return ""
	case <-time.After(90 * time.Second):
		return "expired"
	case msg := <-input:
		if msg.Type != "cast" || msg.Index < 0 || msg.Index >= len(devices) {
			return "invalid"
		}
		d := devices[msg.Index]
		args := []string{"-target", d.IP, "-port", strconv.Itoa(d.Port), "-device-id", d.ID,
			"-cred-backend", "keyring", "-video-codec", "h264", "-s", "1920x1080@30", "-bitrate", "6000", "-target-latency-ms", "350"}
		return stream(ctx, input, emit, path, args)
	}
}

type senderEvent struct {
	Type          string
	Width, Height int
	Audio         bool
}

func stream(ctx context.Context, input <-chan request, emit sendEvent, path string, args []string) string {
	ctx, cancel := context.WithCancel(ctx)
	cmd := command(ctx, path, args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return "sender"
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return "sender"
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return "sender"
	}
	defer func() {
		_ = stdin.Close()
		cancel()
		_ = cmd.Wait()
	}()
	responses := make(chan senderEvent, 2)
	go func() {
		defer close(responses)
		lines := bufio.NewScanner(stdout)
		for lines.Scan() {
			var e senderEvent
			if json.Unmarshal(lines.Bytes(), &e) != nil {
				continue
			}
			select {
			case responses <- e:
			case <-ctx.Done():
				return
			}
		}
	}()
	timeout := time.NewTimer(35 * time.Second)
	defer timeout.Stop()
	ready, needsCode := false, false
	for {
		select {
		case <-ctx.Done():
			return ""
		case <-timeout.C:
			return "timeout"
		case e, ok := <-responses:
			if !ok {
				if ready {
					return "disconnected"
				}
				return "pairing"
			}
			switch e.Type {
			case "pin":
				if ready || needsCode {
					return "pairing"
				}
				needsCode = true
				timeout.Reset(2 * time.Minute)
				if emit(event{"type": "pin"}) != nil {
					return ""
				}
			case "ready":
				if ready || needsCode || e.Width < 16 || e.Width > 1920 || e.Height < 16 || e.Height > 1080 || e.Width%2 != 0 || e.Height%2 != 0 {
					return "sender"
				}
				ready = true
				timeout.Reset(15 * time.Second)
				if emit(event{"type": "ready", "width": e.Width, "height": e.Height, "audio": e.Audio}) != nil {
					return ""
				}
			}
		case msg := <-input:
			if needsCode && msg.Type == "pin" {
				if len(msg.Code) < 1 || len(msg.Code) > 128 || strings.ContainsAny(msg.Code, "\x00\n\r") {
					return "invalid"
				}
				if _, err := io.WriteString(stdin, msg.Code+"\n"); err != nil {
					return "pairing"
				}
				needsCode = false
				timeout.Reset(35 * time.Second)
				continue
			}
			if !ready {
				return "invalid"
			}
			if writeMedia(stdin, msg) != nil {
				return "media"
			}
			timeout.Reset(10 * time.Second)
			if emit(event{"type": "drain"}) != nil {
				return ""
			}
		}
	}
}

func writeMedia(w io.Writer, msg request) error {
	var header [13]byte
	size := len(msg.Data)
	switch msg.Type {
	case "video":
		header[0] = 1
	case "audio":
		header[0] = 2
	default:
		return errors.New("unknown source")
	}
	if size < 1 || size > 2<<20 || msg.At <= 0 || (header[0] == 2 && (size > 32768 || size%4 != 0)) {
		return errors.New("invalid media packet")
	}
	binary.LittleEndian.PutUint32(header[1:], uint32(size))
	binary.LittleEndian.PutUint64(header[5:], uint64(msg.At))
	if _, err := w.Write(header[:]); err != nil {
		return err
	}
	_, err := w.Write(msg.Data)
	return err
}
