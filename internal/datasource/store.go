package datasource

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Store 数据源配置的本地持久化。文件为 JSON，密码字段 AES-GCM 加密后落盘。
type Store struct {
	dir string
	key []byte
	mu  sync.Mutex
}

// diskRecord 落盘结构：密码只存密文，不存明文
type diskRecord struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Type         Type      `json:"type"`
	Host         string    `json:"host"`
	Port         int       `json:"port"`
	User         string    `json:"user"`
	PasswordEnc  string    `json:"passwordEnc"`
	Database     string    `json:"database"`
	Path         string    `json:"path"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

type diskFile struct {
	Version int          `json:"version"`
	Items   []diskRecord `json:"items"`
}

// DefaultDir 配置目录：<系统用户配置目录>/echopendb
func DefaultDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("获取系统配置目录失败: %w", err)
	}
	return filepath.Join(base, "echopendb"), nil
}

// NewStore 创建或打开指定目录下的配置存储
func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("创建配置目录失败: %w", err)
	}
	key, err := LoadOrCreateKey(dir)
	if err != nil {
		return nil, err
	}
	return &Store{dir: dir, key: key}, nil
}

func (s *Store) file() string { return filepath.Join(s.dir, "datasources.json") }

// load 读取全部记录。文件不存在视为首次运行的空列表。
func (s *Store) load() ([]diskRecord, error) {
	b, err := os.ReadFile(s.file())
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取配置文件失败: %w", err)
	}
	var f diskFile
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, fmt.Errorf("解析配置文件失败: %w", err)
	}
	return f.Items, nil
}

// save 原子写入全部记录（临时文件 + rename）
func (s *Store) save(items []diskRecord) error {
	b, err := json.MarshalIndent(diskFile{Version: 1, Items: items}, "", "  ")
	if err != nil {
		return fmt.Errorf("序列化配置失败: %w", err)
	}
	tmp := s.file() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return fmt.Errorf("写入配置文件失败: %w", err)
	}
	if err := os.Rename(tmp, s.file()); err != nil {
		return fmt.Errorf("替换配置文件失败: %w", err)
	}
	return nil
}

func toDisk(ds *DataSource, key []byte) (diskRecord, error) {
	rec := diskRecord{
		ID: ds.ID, Name: ds.Name, Type: ds.Type,
		Host: ds.Host, Port: ds.Port, User: ds.User,
		Database: ds.Database, Path: ds.Path,
		CreatedAt: ds.CreatedAt, UpdatedAt: ds.UpdatedAt,
	}
	if ds.Password != "" {
		enc, err := Encrypt(key, []byte(ds.Password))
		if err != nil {
			return diskRecord{}, fmt.Errorf("加密密码失败: %w", err)
		}
		rec.PasswordEnc = enc
	}
	return rec, nil
}

func fromDisk(rec diskRecord, key []byte) (DataSource, error) {
	ds := DataSource{
		ID: rec.ID, Name: rec.Name, Type: rec.Type,
		Host: rec.Host, Port: rec.Port, User: rec.User,
		Database: rec.Database, Path: rec.Path,
		HasPassword: rec.PasswordEnc != "",
		CreatedAt:   rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
	}
	if rec.PasswordEnc != "" {
		plain, err := Decrypt(key, rec.PasswordEnc)
		if err != nil {
			return DataSource{}, fmt.Errorf("解密数据源 %s 的密码失败: %w", rec.Name, err)
		}
		ds.Password = string(plain)
	}
	return ds, nil
}

// List 返回全部数据源（含解密后的密码，供后端使用；对外暴露前由 app 层清空）
func (s *Store) List() ([]DataSource, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.load()
	if err != nil {
		return nil, err
	}
	out := make([]DataSource, 0, len(recs))
	for _, rec := range recs {
		ds, err := fromDisk(rec, s.key)
		if err != nil {
			return nil, err
		}
		out = append(out, ds)
	}
	return out, nil
}

// Get 按 ID 查找，不存在返回错误
func (s *Store) Get(id string) (DataSource, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.load()
	if err != nil {
		return DataSource{}, err
	}
	for _, rec := range recs {
		if rec.ID == id {
			return fromDisk(rec, s.key)
		}
	}
	return DataSource{}, fmt.Errorf("数据源不存在（id=%s），可能已被删除，请刷新列表", id)
}

// Save 新增或按 ID 更新（调用方负责生成 ID 与时间戳）
func (s *Store) Save(ds *DataSource) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.load()
	if err != nil {
		return err
	}
	rec, err := toDisk(ds, s.key)
	if err != nil {
		return err
	}
	for i := range recs {
		if recs[i].ID == ds.ID {
			// 更新时密码留空表示沿用旧密码
			if rec.PasswordEnc == "" {
				rec.PasswordEnc = recs[i].PasswordEnc
			}
			recs[i] = rec
			return s.save(recs)
		}
	}
	recs = append(recs, rec)
	return s.save(recs)
}

// Delete 按 ID 删除，不存在返回错误
func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.load()
	if err != nil {
		return err
	}
	for i := range recs {
		if recs[i].ID == id {
			recs = append(recs[:i], recs[i+1:]...)
			return s.save(recs)
		}
	}
	return fmt.Errorf("数据源不存在（id=%s），可能已被删除，请刷新列表", id)
}
