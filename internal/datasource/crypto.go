package datasource

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// loadOrCreateKey 读取目录下的 secret.key（32 字节 AES 密钥），不存在则生成。
// 密钥文件删除后已保存的密码将无法解密，只能重新录入。
func loadOrCreateKey(dir string) ([]byte, error) {
	p := filepath.Join(dir, "secret.key")
	b, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		key := make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, fmt.Errorf("生成密钥失败: %w", err)
		}
		if err := os.WriteFile(p, key, 0o600); err != nil {
			return nil, fmt.Errorf("写入密钥文件失败: %w", err)
		}
		return key, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取密钥文件失败: %w", err)
	}
	if len(b) != 32 {
		return nil, fmt.Errorf("密钥文件 %s 长度异常（%d 字节，应为 32），密码无法解密", p, len(b))
	}
	return b, nil
}

// encrypt AES-256-GCM 加密，返回 base64(nonce + 密文)
func encrypt(key, plaintext []byte) (string, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(gcm.Seal(nonce, nonce, plaintext, nil)), nil
}

// decrypt 解密 encrypt 的输出
func decrypt(key []byte, s string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(raw) < gcm.NonceSize() {
		return nil, errors.New("密文长度异常")
	}
	return gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], nil)
}
