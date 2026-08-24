package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"echopendb/internal/datasource"
	"echopendb/internal/ddl"
	"echopendb/internal/meta"
	"echopendb/internal/sqlrun"
)

// App struct
type App struct {
	ctx   context.Context
	store *datasource.Store
	mu    sync.Mutex
	conns map[string]*sql.DB // "dsID\x00库名" → 连接（库名空 = 无默认库的元数据连接）
}

// NewApp creates a new App application struct
func NewApp() *App {
	return &App{conns: make(map[string]*sql.DB)}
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

// resolveDS 按 ID 取完整数据源（含解密后的密码）
func (a *App) resolveDS(id string) (datasource.DataSource, error) {
	st, err := a.ensureStore()
	if err != nil {
		return datasource.DataSource{}, err
	}
	return st.Get(id)
}

// getConn 取（并缓存）数据源在指定库上的连接。database 为空表示不带默认库（元数据跨库浏览用）；
// SQLite 是单文件单库，库名归一为空。配置变更/删除时由 closeConn 失效。
func (a *App) getConn(id, database string) (*sql.DB, datasource.DataSource, error) {
	ds, err := a.resolveDS(id)
	if err != nil {
		return nil, ds, err
	}
	if ds.Type == datasource.TypeSQLite {
		database = ""
	}
	key := id + "\x00" + database
	a.mu.Lock()
	cached := a.conns[key]
	a.mu.Unlock()
	if cached != nil {
		return cached, ds, nil
	}
	db, err := sql.Open(ds.DriverName(), ds.DSNWithDB(database))
	if err != nil {
		return nil, ds, fmt.Errorf("打开连接失败: %w", err)
	}
	ctx, cancel := context.WithTimeout(a.ctx, 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, ds, fmt.Errorf("连接失败: %w", err)
	}
	a.mu.Lock()
	if a.conns[key] != nil {
		db.Close()
		db = a.conns[key]
	} else {
		a.conns[key] = db
	}
	a.mu.Unlock()
	return db, ds, nil
}

// closeConn 关闭并丢弃该数据源的全部缓存连接（配置已改或已删除，旧连接不可再用）
func (a *App) closeConn(id string) {
	prefix := id + "\x00"
	a.mu.Lock()
	var stale []*sql.DB
	for k, c := range a.conns {
		if strings.HasPrefix(k, prefix) {
			stale = append(stale, c)
			delete(a.conns, k)
		}
	}
	a.mu.Unlock()
	for _, c := range stale {
		c.Close()
	}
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
	a.closeConn(ds.ID) // 连接参数可能已变，旧缓存连接作废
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
	if err := st.Delete(id); err != nil {
		return err
	}
	a.closeConn(id)
	return nil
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

// ListDatabases 对象树第一层：MySQL 列出账号可见的全部库，SQLite 固定 main
func (a *App) ListDatabases(dsID string) ([]string, error) {
	conn, ds, err := a.getConn(dsID, "")
	if err != nil {
		return nil, err
	}
	return meta.ListDatabases(conn, ds.Type)
}

// ListTables 对象树第二层：指定库下的表与视图
func (a *App) ListTables(dsID, dbName string) ([]meta.TableInfo, error) {
	conn, ds, err := a.getConn(dsID, "")
	if err != nil {
		return nil, err
	}
	return meta.ListTables(conn, ds.Type, dbName)
}

// ListColumns 对象树第三层：表的列
func (a *App) ListColumns(dsID, dbName, tableName string) ([]meta.ColumnInfo, error) {
	conn, ds, err := a.getConn(dsID, "")
	if err != nil {
		return nil, err
	}
	return meta.ListColumns(conn, ds.Type, dbName, tableName)
}

// GetTableInfo 表管理页签一次取齐列/索引/DDL（视图的索引为空）
func (a *App) GetTableInfo(dsID, dbName, tableName string) (meta.TableDetail, error) {
	conn, ds, err := a.getConn(dsID, "")
	if err != nil {
		return meta.TableDetail{}, err
	}
	cols, err := meta.ListColumns(conn, ds.Type, dbName, tableName)
	if err != nil {
		return meta.TableDetail{}, err
	}
	idx, err := meta.ListIndexes(conn, ds.Type, dbName, tableName)
	if err != nil {
		return meta.TableDetail{}, err
	}
	ddl, err := meta.TableDDL(conn, ds.Type, dbName, tableName)
	if err != nil {
		return meta.TableDetail{}, err
	}
	return meta.TableDetail{Columns: cols, Indexes: idx, DDL: ddl}, nil
}

// BuildTableDDL 可视化建表/改表设计器：按方言生成 DDL（只生成不执行）
func (a *App) BuildTableDDL(req ddl.Request) (string, error) {
	return ddl.Build(req)
}

// BuildDbUser 一键建库/建用户/授权表单：按表单生成 SQL（只生成不执行）
func (a *App) BuildDbUser(req ddl.DbUserRequest) (string, error) {
	return ddl.BuildDbUser(req)
}

// BuildDataChanges 数据网格直接改数据：按数据源方言生成 DELETE/UPDATE/INSERT 语句（只生成不执行）。
// 语句顺序固定为删除 → 更新 → 新增，前端逐条执行时按同一顺序对账已应用的改动。
func (a *App) BuildDataChanges(dsID, tableName string, changes ddl.DataChanges) ([]string, error) {
	ds, err := a.resolveDS(dsID)
	if err != nil {
		return nil, err
	}
	return ddl.BuildDataChanges(ds.Type == datasource.TypeMySQL, tableName, changes)
}

// ListCollations MySQL 建库表单的字符集/排序规则列表
func (a *App) ListCollations(dsID string) ([]meta.CollationInfo, error) {
	conn, ds, err := a.getConn(dsID, "")
	if err != nil {
		return nil, err
	}
	if ds.Type != datasource.TypeMySQL {
		return nil, errors.New("仅 MySQL 支持建库与用户管理")
	}
	return meta.ListCollations(conn)
}

// ExecuteSQL 在指定数据源/库上执行 SQL：多条按分号拆分逐条执行，
// 单条失败即停（错误写在该条的 Error 字段，前面的成功结果仍然返回）
func (a *App) ExecuteSQL(dsID, dbName, sqlText string) ([]sqlrun.StmtResult, error) {
	conn, _, err := a.getConn(dsID, dbName)
	if err != nil {
		return nil, err
	}
	return sqlrun.Run(conn, sqlText), nil
}

// WriteClientLog 前端异常/错误落盘到配置目录 client.log，供用户端问题排查
func (a *App) WriteClientLog(msg string) error {
	dir, err := datasource.DefaultDir()
	if err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, "client.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = fmt.Fprintf(f, "%s %s\n", time.Now().Format("2006-01-02 15:04:05"), strings.ReplaceAll(msg, "\n", " | "))
	return err
}
