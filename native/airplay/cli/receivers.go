// SPDX-License-Identifier: LGPL-3.0-or-later
// CalmSkip addition to doubletake v0.7.0, 2026-12-22.
package main

import (
	"context"
	"doubletake/internal/airplay"
	"encoding/json"
	"os"
	"time"
)

func init() {
	if len(os.Args) != 2 || os.Args[1] != "--calmskip-devices" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	devices, err := airplay.DiscoverAirPlayDevices(ctx)
	cancel()
	if err != nil {
		os.Exit(1)
	}
	list := make([]map[string]any, 0)
	for _, d := range devices {
		if !d.SupportsScreen() || d.RAOPOnly || d.DeviceID == "" {
			continue
		}
		list = append(list, map[string]any{"name": d.Name, "ip": d.IP, "port": d.Port, "id": d.DeviceID})
		if len(list) == 32 {
			break
		}
	}
	if json.NewEncoder(os.Stdout).Encode(list) != nil {
		os.Exit(1)
	}
	os.Exit(0)
}

// Pairing stays in the regular sender. Only replace its terminal prompt.
func calmPrompt(_ string) {
	_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"type": "pin"})
}
