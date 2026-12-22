// SPDX-License-Identifier: LGPL-3.0-or-later
// CalmSkip addition to doubletake v0.7.0, 2026-12-22.
// This build uses only the browser's authorized tab as the capture source.
// No native desktop or audio-loopback implementation is linked.
package airplay

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"time"
)

type tabMedia struct {
	ctx           context.Context
	cancel        context.CancelFunc
	video         chan VideoAccessUnit
	audio         chan nativePCMBlock
	width, height int
}

var tab *tabMedia

func init() {
	openNativeVideo = func(_ context.Context, lifetime context.Context, cfg CaptureConfig, test bool) (*ScreenCapture, error) {
		if test || cfg.VideoCodec != VideoCodecH264 || tab != nil {
			return nil, errors.New("CalmSkip requires a single H.264 tab source")
		}
		ctx, cancel := context.WithCancel(lifetime)
		input := &tabMedia{ctx: ctx, cancel: cancel, video: make(chan VideoAccessUnit, 5), audio: make(chan nativePCMBlock, 16), width: cfg.MaxWidth, height: cfg.MaxHeight}
		tab = input
		enc := encoderResult{name: "CalmSkip WebCodecs", codec: VideoCodecH264, bitrateKbps: cfg.Bitrate}
		sc := &ScreenCapture{frames: input, cancel: cancel, waitCh: make(chan struct{}), format: captureFormat(cfg, enc)}
		go func() { <-ctx.Done(); close(sc.waitCh) }()
		return sc, nil
	}
	openNativeMonitor = func(ctx context.Context) (nativePCMInput, error) {
		input := tab
		if input == nil {
			return nativePCMInput{}, errors.New("no tab video")
		}
		return nativePCMInput{read: func() (nativePCMBlock, error) {
			select {
			case <-ctx.Done():
				return nativePCMBlock{}, io.EOF
			case <-input.ctx.Done():
				return nativePCMBlock{}, io.EOF
			case block := <-input.audio:
				return block, nil
			}
		}}, nil
	}
}

func (t *tabMedia) ReadVideoAccessUnit() (VideoAccessUnit, error) {
	select {
	case <-t.ctx.Done():
		return VideoAccessUnit{}, io.EOF
	case frame := <-t.video:
		return frame, nil
	}
}

// The sender may still need a receiver PIN during setup. Do not consume
// stdin for media or request browser capture until pairing has finished.
func StartCalmTab(audio bool) {
	if tab == nil {
		return
	}
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"type": "ready", "width": tab.width, "height": tab.height, "audio": audio})
	go tab.consume(os.Stdin)
}

func (t *tabMedia) consume(r io.Reader) {
	defer t.cancel()
	var header [13]byte
	for {
		if _, err := io.ReadFull(r, header[:]); err != nil {
			return
		}
		n := binary.LittleEndian.Uint32(header[1:])
		micros := int64(binary.LittleEndian.Uint64(header[5:]))
		if n == 0 || n > 2<<20 || (header[0] != 1 && header[0] != 2) {
			return
		}
		if header[0] == 2 && (n > 32768 || n%4 != 0) {
			return
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(r, buf); err != nil {
			return
		}
		now := time.Now()
		delay := now.UnixMicro() - micros
		if delay > 2_000_000 || delay < -500_000 {
			return
		}
		pts := now.Add(-time.Duration(delay) * time.Microsecond)
		if header[0] == 1 {
			select {
			case t.video <- VideoAccessUnit{AnnexB: buf, PTS: pts}:
			case <-t.ctx.Done():
				return
			}
		} else {
			select {
			case t.audio <- nativePCMBlock{samples: buf, pts: pts}:
			case <-t.ctx.Done():
				return
			}
		}
	}
}
