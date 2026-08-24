package main

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"echopendb/internal/datasource"
)

// App struct
type App struct {
	ctx   context.Context
	store *datasource.Store
}

// NewApp creates a new App application struct
func NewApp() *App {
	return &App{}
}

// startup is called when the app starts. The context is saved
// so we can call the runtime methods
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

// ensureStore 懒初始化配置存储，失败错误显式返回给前端
func (a *App) ensureStore() (*datasource.Store, error) {
	if a.store != nil {
		return a.store, nil
	}
	dir, err := datasource.DefaultDir()
	if err != nil {
		return nil, err
	}
	st, err := datasource.NewStore(dir)
	if err != nil {
		return nil, err
	}
	a.store = st
	return st, nil
}

// mask 返回去掉明文密码的副本（HasPassword 保留，供前端提示）
func mask(ds datasource.DataSource) datasource.DataSource {
	ds.HasPassword = ds.Password != ""
	ds.Password = ""
	return ds
}

// ListDataSources 返回全部数据源（不含明文密码）
func (a *App) ListDataSources() ([]datasource.DataSource, error) {
	st, err := a.ensureStore()
	if err != nil {
		return nil, err
	}
	list, err := st.List()
	if err != nil {
		return nil, err
	}
	out := make([]datasource.DataSource, len(list))
	for i, ds := range list {
		out[i] = mask(ds)
	}
	return out, nil
}

// SaveDataSource 新增或更新数据源。ID 为空表示新增；更新时密码留空表示沿用旧密码。
func (a *App) SaveDataSource(ds datasource.DataSource) (datasource.DataSource, error) {
	st, err := a.ensureStore()
	if err != nil {
		return datasource.DataSource{}, err
	}
	if err := ds.Validate(); err != nil {
		return datasource.DataSource{}, err
	}
	now := time.Now()
	if ds.ID == "" {
		ds.ID = uuid.NewString()
		ds.CreatedAt = now
	} else {
		old, err := st.Get(ds.ID)
		if err != nil {
			return datasource.DataSource{}, err
		}
		ds.CreatedAt = old.CreatedAt
	}
	ds.UpdatedAt = now
	if err := st.Save(&ds); err != nil {
		return datasource.DataSource{}, err
	}
	saved, err := st.Get(ds.ID)
	if err != nil {
		return datasource.DataSource{}, err
	}
	return mask(saved), nil
}

// DeleteDataSource 按 ID 删除数据源
func (a *App) DeleteDataSource(id string) error {
	st, err := a.ensureStore()
	if err != nil {
		return err
	}
	return st.Delete(id)
}

// TestDataSource 用表单当前内容真实连接测试（不落盘）。
// 编辑场景密码留空 = 沿用已保存密码，与保存行为保持一致。
func (a *App) TestDataSource(ds datasource.DataSource) error {
	if ds.ID != "" && ds.Password == "" {
		st, err := a.ensureStore()
		if err != nil {
			return err
		}
		old, err := st.Get(ds.ID)
		if err != nil {
			return err
		}
		ds.Password = old.Password
	}
	return datasource.TestConnection(&ds, 10*time.Second)
}

// PickSQLiteFile 打开系统文件选择框选 SQLite 库文件，取消返回空串
func (a *App) PickSQLiteFile() (string, error) {
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "选择 SQLite 数据库文件",
		Filters: []runtime.FileFilter{
			{DisplayName: "SQLite 数据库 (*.db;*.sqlite;*.sqlite3)", Pattern: "*.db;*.sqlite;*.sqlite3"},
			{DisplayName: "所有文件 (*.*)", Pattern: "*.*"},
		},
	})
}
