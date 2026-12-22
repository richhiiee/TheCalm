package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"

	"golang.org/x/sys/windows/registry"
)

const storeID = "ffikdfibljniiabnkgpihdpdhheammlo"

var hostName = "com.quietfoxlabs.calmskip"

// Chromium derives an unpacked extension's ID from its absolute path when
// the manifest has no key. See components/crx_file/id_util.cc.
func unpackedID(path string) string {
	if len(path) > 1 && path[1] == ':' {
		path = strings.ToUpper(path[:1]) + path[1:]
	}
	values := utf16.Encode([]rune(path))
	b := make([]byte, len(values)*2)
	for i, v := range values {
		binary.LittleEndian.PutUint16(b[2*i:], v)
	}
	hash := sha256.Sum256(b)
	var id strings.Builder
	for _, v := range hash[:16] {
		id.WriteByte('a' + (v >> 4))
		id.WriteByte('a' + (v & 15))
	}
	return id.String()
}

func setup(exe string, command string) bool {
	manifest := filepath.Join(filepath.Dir(exe), hostName+".json")
	install := command != "uninstall"
	extra := ""
	if command == "install" {
		dir := filepath.Join(filepath.Dir(exe), "..", "extension")
		data, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
		var info struct{ Name, Key string }
		if err == nil && json.Unmarshal(data, &info) == nil && info.Name == "CalmSkip" && info.Key == "" {
			extra = unpackedID(dir)
			fmt.Println("Detected the unpacked CalmSkip folder at", dir)
			fmt.Println("Extension ID", extra)
		}
	}
	if install {
		fmt.Println("Register the helper for your Windows account in Brave and Chrome.")
		fmt.Println("It runs only on demand. Keep this folder in place.")
		if command == "install-store" {
			fmt.Println("Only CalmSkip from the Chrome Web Store will have access.")
			fmt.Print("Press Enter to register, or type 'cancel' to exit. ")
		} else {
			fmt.Println("Press Enter for the store and detected copy, paste a different unpacked")
			fmt.Print("CalmSkip extension ID, or type 'cancel' to exit. ")
		}
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil {
			return false
		}
		line = strings.TrimSpace(line)
		if strings.EqualFold(line, "cancel") {
			fmt.Println("Setup cancelled. Nothing changed.")
			return true
		}
		if line != "" {
			if command == "install-store" {
				fmt.Println("Setup cancelled. Nothing changed.")
				return false
			}
			extra = line
		}
	}
	if err := register(exe, manifest, extra, install); err != nil {
		fmt.Println("CalmSkip setup did not finish.", err)
		return false
	}
	if install {
		fmt.Println("Helper registered. Reopen the CalmSkip popup.")
	}
	if !install {
		fmt.Println("This helper is unregistered. You can remove its folder.")
	}
	return true
}

func registrationKeys() []string {
	return []string{"Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\" + hostName,
		"Software\\Google\\Chrome\\NativeMessagingHosts\\" + hostName}
}

func register(exe, manifest, extra string, install bool) error {
	origins := []string{"chrome-extension://" + storeID + "/"}
	if extra != "" && extra != storeID {
		origin := "chrome-extension://" + extra + "/"
		if !extensionOrigin.MatchString(origin) {
			return errors.New("Enter the 32-letter extension ID shown by CalmSkip.")
		}
		origins = append(origins, origin)
	}
	var existing []string
	for _, path := range registrationKeys() {
		key, err := registry.OpenKey(registry.CURRENT_USER, path, registry.QUERY_VALUE)
		if errors.Is(err, registry.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		value, _, err := key.GetStringValue("")
		info, statErr := key.Stat()
		key.Close()
		if err != nil || statErr != nil || !strings.EqualFold(value, manifest) || info.ValueCount != 1 || info.SubKeyCount != 0 {
			return errors.New("Another registration exists. Uninstall that copy before changing folders.")
		}
		existing = append(existing, path)
	}
	if !install {
		for _, path := range existing {
			if err := registry.DeleteKey(registry.CURRENT_USER, path); err != nil {
				return err
			}
		}
		if len(existing) > 0 {
			return os.Remove(manifest)
		}
		return nil
	}
	data, err := json.MarshalIndent(event{"name": hostName, "description": "CalmSkip for Windows", "path": exe, "type": "stdio", "allowed_origins": origins}, "", "  ")
	if err != nil {
		return err
	}
	if err = os.WriteFile(manifest, data, 0600); err != nil {
		return err
	}
	for _, path := range registrationKeys() {
		key, _, err := registry.CreateKey(registry.CURRENT_USER, path, registry.SET_VALUE)
		if err != nil {
			return err
		}
		err = key.SetStringValue("", manifest)
		key.Close()
		if err != nil {
			return err
		}
	}
	return nil
}
