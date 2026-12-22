// CalmSkip's per-connection Windows native messaging host. It opens no server,
// has no autorun entry and exits when the extension closes its port.
package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

const maxMessage = 3 << 20

var extensionOrigin = regexp.MustCompile("^chrome-extension://[a-p]{32}/$")

type event map[string]any
type sendEvent func(event) error
type request struct {
	Type     string    `json:"type"`
	AppID    string    `json:"appId"`
	Index    int       `json:"index"`
	Code     string    `json:"code"`
	Playback *playback `json:"playback"`
	At       int64     `json:"at"`
	Data     []byte    `json:"data"`
}

func readRequest(r io.Reader) (request, error) {
	var size uint32
	var req request
	if err := binary.Read(r, binary.LittleEndian, &size); err != nil {
		return req, err
	}
	if size == 0 || size > maxMessage {
		return req, errors.New("invalid message size")
	}
	data := make([]byte, size)
	if _, err := io.ReadFull(r, data); err != nil {
		return req, err
	}
	req.Index = -1
	err := json.Unmarshal(data, &req)
	return req, err
}

func send(v event) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if err := binary.Write(os.Stdout, binary.LittleEndian, uint32(len(data))); err != nil {
		return err
	}
	_, err = os.Stdout.Write(data)
	return err
}

func serve(ctx context.Context, requests <-chan request, emit sendEvent, senderPath string) string {
	select {
	case <-ctx.Done():
		return ""
	case <-time.After(15 * time.Second):
		return "timeout"
	case first := <-requests:
		switch first.Type {
		case "discord":
			return runDiscord(ctx, first.AppID, requests, emit, dialDiscord)
		case "discover":
			return runAirPlay(ctx, requests, emit, senderPath)
		default:
			return "invalid"
		}
	}
}

func main() {
	exe, err := os.Executable()
	if err != nil || len(os.Args) < 2 {
		return
	}
	switch os.Args[1] {
	case "install", "install-store", "uninstall":
		if !setup(exe, os.Args[1]) {
			os.Exit(1)
		}
		return
	}
	if !extensionOrigin.MatchString(os.Args[1]) {
		return
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	input := make(chan request, 8)
	go func() {
		defer cancel()
		for {
			m, err := readRequest(os.Stdin)
			if err != nil || m.Type == "stop" {
				return
			}
			select {
			case input <- m:
			case <-ctx.Done():
				return
			}
		}
	}()
	if reason := serve(ctx, input, send, filepath.Join(filepath.Dir(exe), "CalmSkipAirPlay.exe")); reason != "" && ctx.Err() == nil {
		_ = send(event{"type": "error", "code": reason})
	}
}
