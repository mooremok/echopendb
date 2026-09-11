// SQL 收藏的本地持久化：sqlfavs.json（与数据源/技能同一配置目录）。
// 收藏是结构化的：除 SQL 文本外记录来源库、引用的表与方言，导入时按当前工作台的
// 目标库与表映射改写引用（见 refs.go）。
package sqlfav

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Fav 一条收藏的 SQL
type Fav struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	SQL       string    `json:"sql"`
	Db        string    `json:"db"`                // 收藏时所在的库（来源信息，导入面板展示用）
	Tables    []string  `json:"tables"`            // SQL 里引用到的表（收藏时解析、用户可在确认弹窗里增删）
	Dialect   string    `json:"dialect,omitempty"` // 来源方言：mysql / postgres / sqlite；空 = 读旧档时按 Mysql 推断
	Mysql     bool      `json:"mysql"`             // 旧字段：收藏自 MySQL（true）还是 SQLite（false），仅为旧存档兼容保留
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// DialectOf 收藏的来源方言，旧档无 Dialect 时按 Mysql 布尔推断
func (f Fav) DialectOf() string {
	switch f.Dialect {
	case "mysql", "postgres", "sqlite":
		return f.Dialect
	}
	if f.Mysql {
		return "mysql"
	}
	return "sqlite"
}

type favFile struct {
	Version int   `json:"version"`
	Items   []Fav `json:"items"`
}

// Store sqlfavs.json 的读写，写入原子（临时文件 + rename）
type Store struct {
	dir string
	mu  sync.Mutex
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("创建配置目录失败: %w", err)
	}
	return &Store{dir: dir}, nil
}

func (s *Store) file() string { return filepath.Join(s.dir, "sqlfavs.json") }

func (s *Store) load() ([]Fav, error) {
	b, err := os.ReadFile(s.file())
	if errors.Is(err, os.ErrNotExist) {
		return []Fav{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取 SQL 收藏失败: %w", err)
	}
	var f favFile
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, fmt.Errorf("解析 SQL 收藏失败: %w", err)
	}
	if f.Items == nil {
		f.Items = []Fav{}
	}
	return f.Items, nil
}

func (s *Store) save(items []Fav) error {
	b, err := json.MarshalIndent(favFile{Version: 1, Items: items}, "", "  ")
	if err != nil {
		return fmt.Errorf("序列化 SQL 收藏失败: %w", err)
	}
	tmp := s.file() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return fmt.Errorf("写入 SQL 收藏失败: %w", err)
	}
	if err := os.Rename(tmp, s.file()); err != nil {
		return fmt.Errorf("替换 SQL 收藏失败: %w", err)
	}
	return nil
}

// List 全部收藏
func (s *Store) List() ([]Fav, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.load()
}

// Save 新增或按 ID 更新（ID 空则生成）；名称与 SQL 非空由 app 层校验
func (s *Store) Save(f *Fav) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	items, err := s.load()
	if err != nil {
		return err
	}
	if f.Tables == nil {
		f.Tables = []string{}
	}
	f.Mysql = f.DialectOf() == "mysql" // 旧字段与 Dialect 保持一致，双向兼容
	now := time.Now()
	if f.ID == "" {
		f.ID = uuid.NewString()
		f.CreatedAt = now
		items = append(items, *f)
	} else {
		found := false
		for i := range items {
			if items[i].ID == f.ID {
				f.CreatedAt = items[i].CreatedAt // 更新不覆盖创建时间
				found = true
				break
			}
		}
		if !found {
			return fmt.Errorf("收藏不存在（id=%s），可能已被删除，请刷新列表", f.ID)
		}
	}
	f.UpdatedAt = now
	for i := range items {
		if items[i].ID == f.ID {
			items[i] = *f
		}
	}
	return s.save(items)
}

// Delete 按 ID 删除
func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	items, err := s.load()
	if err != nil {
		return err
	}
	for i := range items {
		if items[i].ID == id {
			items = append(items[:i], items[i+1:]...)
			return s.save(items)
		}
	}
	return fmt.Errorf("收藏不存在（id=%s），可能已被删除，请刷新列表", id)
}
