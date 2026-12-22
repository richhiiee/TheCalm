// SPDX-License-Identifier: LGPL-3.0-or-later
package airplay

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"testing"
	"time"
)

func TestCalmTabSource(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer func() { tab = nil }()
	capture, err := openNativeVideo(ctx, ctx, CaptureConfig{VideoCodec: VideoCodecH264, MaxWidth: 1280, MaxHeight: 720, FPS: 30}, false)
	if err != nil {
		t.Fatal(err)
	}
	defer capture.Stop()
	audio, err := openNativeMonitor(ctx)
	if err != nil {
		t.Fatal(err)
	}
	pipe, writer := io.Pipe()
	defer writer.Close()
	go tab.consume(pipe)
	send := func(kind byte, data []byte) {
		var b bytes.Buffer
		b.WriteByte(kind)
		binary.Write(&b, binary.LittleEndian, uint32(len(data)))
		binary.Write(&b, binary.LittleEndian, time.Now().UnixMicro())
		b.Write(data)
		if _, err := writer.Write(b.Bytes()); err != nil {
			t.Fatal(err)
		}
	}
	video := []byte{0, 0, 0, 1, 0x65, 0x12, 0x34}
	pcm := []byte{1, 0, 2, 0, 3, 0, 4, 0}
	send(1, video)
	send(2, pcm)
	frame, err := capture.ReadVideoAccessUnit()
	if err != nil || !bytes.Equal(frame.AnnexB, video) || frame.PTS.IsZero() {
		t.Fatal("bad tab video")
	}
	block, err := audio.read()
	if err != nil || !bytes.Equal(block.samples, pcm) || block.pts.IsZero() {
		t.Fatal("bad tab PCM")
	}
	writer.Close()
	select {
	case <-tab.ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("EOF did not end input")
	}
}

func TestCalmTabInvalidInputStops(t *testing.T) {
	for _, b := range [][]byte{{}, {1, 2, 3}, make([]byte, 13), {2, 3, 0, 0, 0, 3, 1, 2, 3, 0, 0, 0, 0}, {1, 0, 0, 64, 0, 1, 1, 1, 1, 0, 0, 0, 0}} {
		ctx, cancel := context.WithCancel(context.Background())
		s := tabMedia{ctx: ctx, cancel: cancel}
		s.consume(bytes.NewReader(b))
		if ctx.Err() == nil {
			t.Fatal("invalid input accepted")
		}
	}
}
