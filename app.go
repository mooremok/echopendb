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
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"echopendb/internal/ai"
	"echopendb/internal/datasource"
	"echopendb/internal/ddl"
	"echopendb/internal/meta"
	"echopendb/internal/sqlfav"
	"echopendb/internal/sqlrun"
)

// App struct
type App struct {
	ctx       context.Context
	store     *datasource.Store
	mu        sync.Mutex
	conns     map[string]*sql.DB // "dsID\x00库名" → 连接（库名空 = 无默认库的元数据连接）
	aiStore   *ai.Store
	aiMu      sync.Mutex
	aiCancels map[string]context.CancelFunc // 进行中的 AI 流式对话，cid → 取消函数
	closing   atomic.Bool                   // 用户已在关闭确认弹窗里选择退出，OnBeforeClose 据此放行
}

// NewApp creates a new App application struct
func NewApp() *App {
	return &App{conns: make(map[string]*sql.DB), aiCancels: make(map[string]context.CancelFunc)}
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

// ListDatabases 对象树第一层：MySQL 列出账号可见的全部库，PG 列当前库下的 schema，SQLite 固定 main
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

// ListTableColumns 一次取全库「表→列名」映射，SQL 编辑器补全用
func (a *App) ListTableColumns(dsID, dbName string) (map[string][]string, error) {
	conn, ds, err := a.getConn(dsID, "")
	if err != nil {
		return nil, err
	}
	return meta.TableColumns(conn, ds.Type, dbName)
}

// GetTableInfo 表管理页签一次取齐列/索引/外键/DDL（视图的索引与外键为空）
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
	fks, err := meta.ListForeignKeys(conn, ds.Type, dbName, tableName)
	if err != nil {
		return meta.TableDetail{}, err
	}
	ddl, err := meta.TableDDL(conn, ds.Type, dbName, tableName)
	if err != nil {
		return meta.TableDetail{}, err
	}
	return meta.TableDetail{Columns: cols, Indexes: idx, ForeignKeys: fks, DDL: ddl}, nil
}

// BuildTableDDL 可视化建表/改表设计器：按方言生成 DDL（只生成不执行）
func (a *App) BuildTableDDL(req ddl.Request) (string, error) {
	return ddl.Build(req)
}

// BuildDbUser 一键建库/建用户/授权表单：按表单生成 SQL（只生成不执行）
func (a *App) BuildDbUser(req ddl.DbUserRequest) (string, error) {
	return ddl.BuildDbUser(req)
}

// dialectOf 数据源类型 → ddl/sqlfav 使用的方言标识
func dialectOf(t datasource.Type) string {
	switch t {
	case datasource.TypeMySQL:
		return ddl.DialectMysql
	case datasource.TypePostgres:
		return ddl.DialectPostgres
	default:
		return ddl.DialectSqlite
	}
}

// BuildDataChanges 数据网格直接改数据：按数据源方言生成 DELETE/UPDATE/INSERT 语句（只生成不执行）。
// 语句顺序固定为删除 → 更新 → 新增，前端逐条执行时按同一顺序对账已应用的改动。
func (a *App) BuildDataChanges(dsID, tableName string, changes ddl.DataChanges) ([]string, error) {
	ds, err := a.resolveDS(dsID)
	if err != nil {
		return nil, err
	}
	return ddl.BuildDataChanges(dialectOf(ds.Type), tableName, changes)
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

// ---- AI 助手 ----

// ensureAiStore 懒初始化 AI 配置存储（与数据源配置同目录同密钥）
func (a *App) ensureAiStore() (*ai.Store, error) {
	if a.aiStore != nil {
		return a.aiStore, nil
	}
	dir, err := datasource.DefaultDir()
	if err != nil {
		return nil, err
	}
	st, err := ai.NewStore(dir)
	if err != nil {
		return nil, err
	}
	a.aiStore = st
	return st, nil
}

// aiChanged 广播 AI 配置/技能已变更：设置页与 AI 面板是两个独立挂载的视图，
// 面板靠这个事件即时重拉状态，否则首次配好 Key 后面板仍是「未配置」（旧版刷新
// 挂在设置弹窗关闭时机上，改为中心页签后链路断了）
func (a *App) aiChanged() {
	runtime.EventsEmit(a.ctx, "ai:config")
}

// GetAiConfig 供应商管理页数据：注册表（端点/常用模型/能力）+ 每家已保存的 Key 状态与所选模型
func (a *App) GetAiConfig() (ai.AiConfig, error) {
	st, err := a.ensureAiStore()
	if err != nil {
		return ai.AiConfig{}, err
	}
	return st.AiConfig()
}

// SaveAiProvider 保存某供应商的模型与思考开关；apiKey 留空表示沿用已保存的 Key
func (a *App) SaveAiProvider(id, model string, thinking bool, apiKey string) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	if err := st.SaveProvider(id, strings.TrimSpace(model), thinking, strings.TrimSpace(apiKey)); err != nil {
		return err
	}
	a.aiChanged()
	return nil
}

// UseAiProvider 切换当前使用的供应商（需已配 Key 和模型）
func (a *App) UseAiProvider(id string) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	if err := st.UseProvider(id); err != nil {
		return err
	}
	a.aiChanged()
	return nil
}

// DeleteAiProviderModel 删除某供应商的自定义模型（内置与使用中的拒绝删除）
func (a *App) DeleteAiProviderModel(id, model string) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	if err := st.DeleteProviderModel(id, model); err != nil {
		return err
	}
	a.aiChanged()
	return nil
}

// AddAiProviderModel 给某供应商显式添加自定义模型（不改变当前选用）
func (a *App) AddAiProviderModel(id, model string) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	if err := st.AddProviderModel(id, strings.TrimSpace(model)); err != nil {
		return err
	}
	a.aiChanged()
	return nil
}

// TestAiProvider 测供应商连通性；apiKey 留空则用已保存的 Key（都没配置则显式报错）。
// 模型优先用该供应商已配置的，其次注册表第一个常用模型；只发 max_tokens=1 的最省请求
func (a *App) TestAiProvider(id, apiKey string) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	p, err := ai.FindProvider(id)
	if err != nil {
		return err
	}
	cfg, err := st.AiConfig()
	if err != nil {
		return err
	}
	model := ""
	for _, info := range cfg.Providers {
		if info.ID == id {
			model = info.Model
			break
		}
	}
	if model == "" {
		model = p.Models[0]
	}
	if apiKey == "" {
		if apiKey, err = st.ProviderKey(id); err != nil {
			return err
		}
	}
	return ai.PingProvider(p.BaseURL, apiKey, model)
}

// ListSkills 全部技能（对话时由前端注入系统提示）
func (a *App) ListSkills() ([]ai.Skill, error) {
	st, err := a.ensureAiStore()
	if err != nil {
		return nil, err
	}
	return st.Skills()
}

// SaveSkill 新增或更新技能（ID 空为新增）
func (a *App) SaveSkill(sk ai.Skill) (ai.Skill, error) {
	st, err := a.ensureAiStore()
	if err != nil {
		return sk, err
	}
	if strings.TrimSpace(sk.Name) == "" || strings.TrimSpace(sk.Content) == "" {
		return sk, errors.New("技能名称和内容不能为空")
	}
	sk.Name = strings.TrimSpace(sk.Name)
	sk.Content = strings.TrimSpace(sk.Content)
	err = st.SaveSkill(&sk)
	if err != nil {
		return sk, err
	}
	a.aiChanged()
	return sk, nil
}

// DeleteSkill 删除技能
func (a *App) DeleteSkill(id string) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	if err := st.DeleteSkill(id); err != nil {
		return err
	}
	a.aiChanged()
	return nil
}

// ensureFavStore 懒初始化 SQL 收藏存储（与数据源/技能同一配置目录）
func (a *App) ensureFavStore() (*sqlfav.Store, error) {
	dir, err := datasource.DefaultDir()
	if err != nil {
		return nil, err
	}
	return sqlfav.NewStore(dir)
}

// ListSqlFavs 全部 SQL 收藏
func (a *App) ListSqlFavs() ([]sqlfav.Fav, error) {
	st, err := a.ensureFavStore()
	if err != nil {
		return nil, err
	}
	return st.List()
}

// SaveSqlFav 新增或更新 SQL 收藏（ID 空为新增）
func (a *App) SaveSqlFav(f sqlfav.Fav) (sqlfav.Fav, error) {
	st, err := a.ensureFavStore()
	if err != nil {
		return f, err
	}
	f.Name = strings.TrimSpace(f.Name)
	f.SQL = strings.TrimSpace(f.SQL)
	if f.Name == "" || f.SQL == "" {
		return f, errors.New("收藏的名称和 SQL 不能为空")
	}
	err = st.Save(&f)
	return f, err
}

// DeleteSqlFav 删除 SQL 收藏
func (a *App) DeleteSqlFav(id string) error {
	st, err := a.ensureFavStore()
	if err != nil {
		return err
	}
	return st.Delete(id)
}

// ParseSqlRefs 解析 SQL 里引用到的库与表（收藏确认弹窗预填用）
func (a *App) ParseSqlRefs(sqlText string) sqlfav.Refs {
	return sqlfav.ParseRefs(sqlText)
}

// RewriteSqlRefs 导入收藏时按当前工作台改写库表引用：
// MySQL/PG 目标把限定前缀换成当前库（PG 为 schema），SQLite 目标删掉前缀；表名按映射替换
func (a *App) RewriteSqlRefs(sqlText string, dialect string, targetDb string, tableMap map[string]string) string {
	return sqlfav.RewriteRefs(sqlText, dialect, targetDb, tableMap)
}

// GetAiChatState 上次的聊天记录与选中的表上下文（重启恢复）
func (a *App) GetAiChatState() (ai.ChatState, error) {
	st, err := a.ensureAiStore()
	if err != nil {
		return ai.ChatState{}, err
	}
	return st.ChatState()
}

// SaveAiChatState 覆盖保存聊天记录与表上下文（前端在流结束/改选表/清空时调用）
func (a *App) SaveAiChatState(s ai.ChatState) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	return st.SaveChatState(s)
}

// GetWorkbenchState 上次的 SQL 工作台状态（无存档返回 null）
func (a *App) GetWorkbenchState() (any, error) {
	st, err := a.ensureAiStore()
	if err != nil {
		return nil, err
	}
	return st.WorkbenchState()
}

// SaveWorkbenchState 整份覆盖保存 SQL 工作台状态（结构由前端定义演进，后端只持久化）
func (a *App) SaveWorkbenchState(v any) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	return st.SaveWorkbenchState(v)
}

// GetTableDDL 单表建表语句，AI 上下文注入用
func (a *App) GetTableDDL(dsID, dbName, tableName string) (string, error) {
	conn, ds, err := a.getConn(dsID, "")
	if err != nil {
		return "", err
	}
	return meta.TableDDL(conn, ds.Type, dbName, tableName)
}

// AiChat 发起一轮流式对话（阻塞到流结束）。每个增量通过 ai:chunk 事件推送：
// {cid, reasoning?, delta?, done, error?}。请求失败也以 done+error 事件收尾，
// 本方法只在配置缺失这类前置错误上返回 error。
func (a *App) AiChat(cid string, messages []ai.Message) error {
	st, err := a.ensureAiStore()
	if err != nil {
		return err
	}
	act, err := st.Active()
	if err != nil {
		return err
	}
	if cid == "" {
		return errors.New("会话 id 不能为空")
	}

	ctx, cancel := context.WithCancel(a.ctx)
	a.aiMu.Lock()
	a.aiCancels[cid] = cancel
	a.aiMu.Unlock()
	defer func() {
		a.aiMu.Lock()
		delete(a.aiCancels, cid)
		a.aiMu.Unlock()
		cancel()
	}()

	err = ai.StreamChat(ctx, act.Provider.BaseURL, act.APIKey, act.Model, act.Provider.Thinking && act.Thinking, messages, func(ch ai.Chunk) {
		ch.CID = cid
		runtime.EventsEmit(a.ctx, "ai:chunk", ch)
	})
	if err != nil && ctx.Err() != nil {
		err = nil // 用户主动停止
	}
	final := ai.Chunk{CID: cid, Done: true}
	if err != nil {
		final.Error = err.Error()
	}
	runtime.EventsEmit(a.ctx, "ai:chunk", final)
	return nil
}

// AiStop 中止一轮进行中的流式对话
func (a *App) AiStop(cid string) {
	a.aiMu.Lock()
	cancel := a.aiCancels[cid]
	a.aiMu.Unlock()
	if cancel != nil {
		cancel()
	}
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

// ConfirmClose 关闭确认弹窗的「退出」：置放行标志后退出（Quit 同样过 OnBeforeClose，据此放行）
func (a *App) ConfirmClose() {
	a.closing.Store(true)
	runtime.Quit(a.ctx)
}
