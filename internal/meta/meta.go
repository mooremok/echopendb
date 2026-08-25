// Package meta 提供对象树所需的方言元数据查询：
// MySQL 走 information_schema，SQLite 走 sqlite_master / PRAGMA。
package meta

import (
	"database/sql"
	"fmt"
	"sort"
	"strings"

	"echopendb/internal/datasource"
)

// TableInfo 表或视图
type TableInfo struct {
	Name    string `json:"name"`
	Type    string `json:"type"` // table | view
	Comment string `json:"comment"`
}

// ColumnInfo 列。Default 为 nil 表示无默认值；Key 用 MySQL 风格（PRI/UNI/MUL，SQLite 仅 PRI）；
// Extra 透传 MySQL EXTRA（auto_increment / on update ...），SQLite 为空
type ColumnInfo struct {
	Name     string  `json:"name"`
	Type     string  `json:"type"`
	Nullable bool    `json:"nullable"`
	Key      string  `json:"key"`
	Default  *string `json:"default"`
	Extra    string  `json:"extra"`
	Comment  string  `json:"comment"`
}

// IndexInfo 索引。Primary 表示主键索引；Type 为 BTREE/FULLTEXT 等，SQLite 为空。
// ponytail: 函数索引/表达式列显示为 "(表达式)"，不解析表达式内容
type IndexInfo struct {
	Name    string   `json:"name"`
	Columns []string `json:"columns"`
	Unique  bool     `json:"unique"`
	Primary bool     `json:"primary"`
	Type    string   `json:"type"`
}

// ForeignKey 外键：本表 Columns 按序引用 RefSchema 库 RefTable 表的 RefColumns（一一对应）。
// SQLite 的外键无名称，用 fk_<PRAGMA id> 代号；隐式引用父表主键时 RefColumns 由父表主键解析而来
type ForeignKey struct {
	Name       string   `json:"name"`
	Columns    []string `json:"columns"`
	RefSchema  string   `json:"refSchema"`
	RefTable   string   `json:"refTable"`
	RefColumns []string `json:"refColumns"`
}

// TableDetail 表管理页一次取齐的数据
type TableDetail struct {
	Columns     []ColumnInfo `json:"columns"`
	Indexes     []IndexInfo  `json:"indexes"`
	ForeignKeys []ForeignKey `json:"foreignKeys"`
	DDL         string       `json:"ddl"`
}

// ListDatabases 列库。SQLite 单文件库固定返回 ["main"]。
func ListDatabases(db *sql.DB, dsType datasource.Type) ([]string, error) {
	if dsType == datasource.TypeSQLite {
		return []string{"main"}, nil
	}
	rows, err := db.Query(`SELECT schema_name FROM information_schema.schemata ORDER BY schema_name`)
	if err != nil {
		return nil, fmt.Errorf("查询库列表失败: %w", err)
	}
	defer rows.Close()
	// make 出空切片：nil 会被 JSON 编成 null，前端 .map/.length 直接崩（系统表会命中零行）
	out := make([]string, 0)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("读取库列表失败: %w", err)
		}
		out = append(out, name)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取库列表失败: %w", err)
	}
	return out, nil
}

// ListTables 列指定库下的表与视图（按名称排序）。SQLite 忽略 schema（单库）。
func ListTables(db *sql.DB, dsType datasource.Type, schema string) ([]TableInfo, error) {
	var rows *sql.Rows
	var err error
	if dsType == datasource.TypeSQLite {
		rows, err = db.Query(`SELECT name, type FROM sqlite_master
			WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\_%' ESCAPE '\'
			ORDER BY name`)
	} else {
		rows, err = db.Query(`SELECT table_name, table_type, COALESCE(table_comment,'')
			FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name`, schema)
	}
	if err != nil {
		return nil, fmt.Errorf("查询表列表失败: %w", err)
	}
	defer rows.Close()
	out := make([]TableInfo, 0)
	for rows.Next() {
		var t TableInfo
		var typ string
		if dsType == datasource.TypeSQLite {
			if err := rows.Scan(&t.Name, &typ); err != nil {
				return nil, fmt.Errorf("读取表列表失败: %w", err)
			}
		} else {
			if err := rows.Scan(&t.Name, &typ, &t.Comment); err != nil {
				return nil, fmt.Errorf("读取表列表失败: %w", err)
			}
		}
		t.Type = "table"
		if strings.EqualFold(typ, "view") {
			t.Type = "view"
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取表列表失败: %w", err)
	}
	return out, nil
}

// ListColumns 列出表的列（按定义顺序）。SQLite 忽略 schema。
func ListColumns(db *sql.DB, dsType datasource.Type, schema, table string) ([]ColumnInfo, error) {
	var rows *sql.Rows
	var err error
	if dsType == datasource.TypeSQLite {
		// 表名来自本包 ListTables 的结果，仍做引号转义防注入
		q := fmt.Sprintf(`PRAGMA table_info("%s")`, strings.ReplaceAll(table, `"`, `""`))
		rows, err = db.Query(q)
	} else {
		rows, err = db.Query(`SELECT column_name, column_type, is_nullable,
			COALESCE(column_key,''), column_default, COALESCE(extra,''), COALESCE(column_comment,'')
			FROM information_schema.columns
			WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`, schema, table)
	}
	if err != nil {
		return nil, fmt.Errorf("查询列信息失败: %w", err)
	}
	defer rows.Close()
	out := make([]ColumnInfo, 0)
	for rows.Next() {
		var c ColumnInfo
		var nullable string
		var def sql.NullString
		if dsType == datasource.TypeSQLite {
			var cid, notNull, pk int
			if err := rows.Scan(&cid, &c.Name, &c.Type, &notNull, &def, &pk); err != nil {
				return nil, fmt.Errorf("读取列信息失败: %w", err)
			}
			c.Nullable = notNull == 0
			if pk > 0 {
				c.Key = "PRI"
			}
		} else {
			if err := rows.Scan(&c.Name, &c.Type, &nullable, &c.Key, &def, &c.Extra, &c.Comment); err != nil {
				return nil, fmt.Errorf("读取列信息失败: %w", err)
			}
			c.Nullable = nullable == "YES"
		}
		if def.Valid {
			v := def.String
			c.Default = &v
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取列信息失败: %w", err)
	}
	return out, nil
}

// TableColumns 一次取全库「表→列名」映射，SQL 编辑器补全用。
// MySQL 一条 information_schema 查询取齐（远程库避免逐表往返）；SQLite 逐表 PRAGMA（本地快）。
func TableColumns(db *sql.DB, dsType datasource.Type, schema string) (map[string][]string, error) {
	if dsType == datasource.TypeSQLite {
		tables, err := ListTables(db, dsType, schema)
		if err != nil {
			return nil, err
		}
		out := make(map[string][]string, len(tables))
		for _, t := range tables {
			cols, err := ListColumns(db, dsType, schema, t.Name)
			if err != nil {
				return nil, err
			}
			names := make([]string, 0, len(cols))
			for _, c := range cols {
				names = append(names, c.Name)
			}
			out[t.Name] = names
		}
		return out, nil
	}
	rows, err := db.Query(`SELECT table_name, column_name FROM information_schema.columns
		WHERE table_schema = ? ORDER BY table_name, ordinal_position`, schema)
	if err != nil {
		return nil, fmt.Errorf("查询全库列信息失败: %w", err)
	}
	defer rows.Close()
	out := make(map[string][]string)
	for rows.Next() {
		var table, column string
		if err := rows.Scan(&table, &column); err != nil {
			return nil, fmt.Errorf("读取全库列信息失败: %w", err)
		}
		out[table] = append(out[table], column)
	}
	return out, rows.Err()
}

// ListIndexes 列出表的索引（按索引名排序）。SQLite 忽略 schema。
// MySQL 走 information_schema.statistics（支持参数化）；SQLite 走 PRAGMA index_list + index_info。
func ListIndexes(db *sql.DB, dsType datasource.Type, schema, table string) ([]IndexInfo, error) {
	if dsType == datasource.TypeSQLite {
		q := fmt.Sprintf(`PRAGMA index_list("%s")`, strings.ReplaceAll(table, `"`, `""`))
		rows, err := db.Query(q)
		if err != nil {
			return nil, fmt.Errorf("查询索引失败: %w", err)
		}
		defer rows.Close()
		type rawIdx struct {
			name   string
			unique bool
			origin string
		}
		var list []rawIdx
		nCols, _ := rows.Columns()
		for rows.Next() {
			var seq, uniq int
			var name, origin string
			// 老版本 SQLite 的 index_list 没有 origin/partial 列
			if len(nCols) >= 5 {
				if err := rows.Scan(&seq, &name, &uniq, &origin, new(int)); err != nil {
					return nil, fmt.Errorf("读取索引失败: %w", err)
				}
			} else if err := rows.Scan(&seq, &name, &uniq); err != nil {
				return nil, fmt.Errorf("读取索引失败: %w", err)
			}
			list = append(list, rawIdx{name, uniq == 1, origin})
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("读取索引失败: %w", err)
		}
		out := make([]IndexInfo, 0, len(list))
		for _, ix := range list {
			cols, err := sqliteIndexColumns(db, ix.name)
			if err != nil {
				return nil, err
			}
			out = append(out, IndexInfo{
				Name: ix.name, Columns: cols, Unique: ix.unique,
				Primary: ix.origin == "pk",
			})
		}
		return out, nil
	}
	rows, err := db.Query(`SELECT index_name, non_unique, index_type, column_name
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ?
		ORDER BY index_name, seq_in_index`, schema, table)
	if err != nil {
		return nil, fmt.Errorf("查询索引失败: %w", err)
	}
	defer rows.Close()
	var order []string
	byName := map[string]*IndexInfo{}
	for rows.Next() {
		var name, idxType string
		var nonUnique int
		var col sql.NullString
		if err := rows.Scan(&name, &nonUnique, &idxType, &col); err != nil {
			return nil, fmt.Errorf("读取索引失败: %w", err)
		}
		ix := byName[name]
		if ix == nil {
			ix = &IndexInfo{
				Name: name, Unique: nonUnique == 0, Type: idxType,
				Primary: name == "PRIMARY",
			}
			byName[name] = ix
			order = append(order, name)
		}
		colName := "(表达式)"
		if col.Valid {
			colName = col.String
		}
		ix.Columns = append(ix.Columns, colName)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取索引失败: %w", err)
	}
	out := make([]IndexInfo, 0, len(order))
	for _, name := range order {
		out = append(out, *byName[name])
	}
	return out, nil
}

// sqliteIndexColumns 取单个索引的列（按定义顺序），表达式列显示为 "(表达式)"
func sqliteIndexColumns(db *sql.DB, indexName string) ([]string, error) {
	q := fmt.Sprintf(`PRAGMA index_info("%s")`, strings.ReplaceAll(indexName, `"`, `""`))
	rows, err := db.Query(q)
	if err != nil {
		return nil, fmt.Errorf("查询索引列失败: %w", err)
	}
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var seqno, cid int
		var name sql.NullString
		if err := rows.Scan(&seqno, &cid, &name); err != nil {
			return nil, fmt.Errorf("读取索引列失败: %w", err)
		}
		if name.Valid && name.String != "" {
			cols = append(cols, name.String)
		} else {
			cols = append(cols, "(表达式)")
		}
	}
	return cols, rows.Err()
}

// sqlitePkColumns 取表的主键列（按定义顺序），解析隐式引用父表主键的外键用
func sqlitePkColumns(db *sql.DB, table string) ([]string, error) {
	q := fmt.Sprintf(`PRAGMA table_info("%s")`, strings.ReplaceAll(table, `"`, `""`))
	rows, err := db.Query(q)
	if err != nil {
		return nil, fmt.Errorf("查询主键列失败: %w", err)
	}
	defer rows.Close()
	type pkCol struct {
		pos  int
		name string
	}
	var pks []pkCol
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var def any
		if err := rows.Scan(&cid, &name, &typ, &notNull, &def, &pk); err != nil {
			return nil, fmt.Errorf("读取主键列失败: %w", err)
		}
		if pk > 0 {
			pks = append(pks, pkCol{pk, name})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.Slice(pks, func(i, j int) bool { return pks[i].pos < pks[j].pos })
	out := make([]string, 0, len(pks))
	for _, p := range pks {
		out = append(out, p.name)
	}
	return out, nil
}

// ListForeignKeys 列出表上声明的外键（按外键名排序）。SQLite 忽略 schema；
// MySQL 走 information_schema.key_column_usage（referenced_table_name 非空即外键）
func ListForeignKeys(db *sql.DB, dsType datasource.Type, schema, table string) ([]ForeignKey, error) {
	if dsType == datasource.TypeSQLite {
		q := fmt.Sprintf(`PRAGMA foreign_key_list("%s")`, strings.ReplaceAll(table, `"`, `""`))
		rows, err := db.Query(q)
		if err != nil {
			return nil, fmt.Errorf("查询外键失败: %w", err)
		}
		defer rows.Close()
		type rawFkCol struct {
			id       int
			seq      int
			refTable string
			from     string
			to       sql.NullString
		}
		var list []rawFkCol
		for rows.Next() {
			var c rawFkCol
			var onUpdate, onDelete, match string
			if err := rows.Scan(&c.id, &c.seq, &c.refTable, &c.from, &c.to, &onUpdate, &onDelete, &match); err != nil {
				return nil, fmt.Errorf("读取外键失败: %w", err)
			}
			list = append(list, c)
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("读取外键失败: %w", err)
		}
		// PRAGMA 按 id 倒序返回，先按 (id, seq) 排正
		sort.Slice(list, func(i, j int) bool {
			if list[i].id != list[j].id {
				return list[i].id < list[j].id
			}
			return list[i].seq < list[j].seq
		})
		out := make([]ForeignKey, 0)
		for i := 0; i < len(list); {
			j := i
			for j < len(list) && list[j].id == list[i].id {
				j++
			}
			fk := ForeignKey{
				Name:      fmt.Sprintf("fk_%d", list[i].id),
				RefSchema: schema,
				RefTable:  list[i].refTable,
			}
			for _, c := range list[i:j] {
				fk.Columns = append(fk.Columns, c.from)
				fk.RefColumns = append(fk.RefColumns, c.to.String)
			}
			// 引用列为空 = 隐式引用父表主键，解析出真实列名
			if len(fk.RefColumns) > 0 && fk.RefColumns[0] == "" {
				pks, err := sqlitePkColumns(db, fk.RefTable)
				if err != nil {
					return nil, err
				}
				if len(pks) != len(fk.RefColumns) {
					return nil, fmt.Errorf("外键引用 %s 的主键，但主键列数 %d 与外键列数 %d 对不上", fk.RefTable, len(pks), len(fk.RefColumns))
				}
				fk.RefColumns = pks
			}
			out = append(out, fk)
			i = j
		}
		return out, nil
	}
	rows, err := db.Query(`SELECT constraint_name, column_name,
		referenced_table_schema, referenced_table_name, referenced_column_name
		FROM information_schema.key_column_usage
		WHERE table_schema = ? AND table_name = ? AND referenced_table_name IS NOT NULL
		ORDER BY constraint_name, ordinal_position`, schema, table)
	if err != nil {
		return nil, fmt.Errorf("查询外键失败: %w", err)
	}
	defer rows.Close()
	var order []string
	byName := map[string]*ForeignKey{}
	for rows.Next() {
		var name, col, refSchema, refTable, refCol string
		if err := rows.Scan(&name, &col, &refSchema, &refTable, &refCol); err != nil {
			return nil, fmt.Errorf("读取外键失败: %w", err)
		}
		fk := byName[name]
		if fk == nil {
			fk = &ForeignKey{Name: name, RefSchema: refSchema, RefTable: refTable}
			byName[name] = fk
			order = append(order, name)
		}
		fk.Columns = append(fk.Columns, col)
		fk.RefColumns = append(fk.RefColumns, refCol)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取外键失败: %w", err)
	}
	out := make([]ForeignKey, 0, len(order))
	for _, name := range order {
		out = append(out, *byName[name])
	}
	return out, nil
}

// TableDDL 取建表（或建视图）语句。SQLite 来自 sqlite_master；MySQL 表用 SHOW CREATE TABLE，
// 视图用 information_schema.views（SHOW CREATE VIEW 的返回列数随版本变化，不便 Scan）
func TableDDL(db *sql.DB, dsType datasource.Type, schema, table string) (string, error) {
	if dsType == datasource.TypeSQLite {
		var ddl sql.NullString
		if err := db.QueryRow(`SELECT sql FROM sqlite_master WHERE type IN ('table','view') AND name = ?`, table).Scan(&ddl); err != nil {
			return "", fmt.Errorf("查询建表语句失败: %w", err)
		}
		return ddl.String + ";", nil
	}
	var tableType string
	if err := db.QueryRow(`SELECT table_type FROM information_schema.tables
		WHERE table_schema = ? AND table_name = ?`, schema, table).Scan(&tableType); err != nil {
		return "", fmt.Errorf("查询对象类型失败: %w", err)
	}
	if tableType == "VIEW" {
		var def sql.NullString
		if err := db.QueryRow(`SELECT view_definition FROM information_schema.views
			WHERE table_schema = ? AND table_name = ?`, schema, table).Scan(&def); err != nil {
			return "", fmt.Errorf("查询视图定义失败: %w", err)
		}
		return fmt.Sprintf("CREATE VIEW %s AS\n%s;", quoteMySQL(table), def.String), nil
	}
	esc := func(s string) string { return strings.ReplaceAll(s, "`", "``") }
	var name, ddl string
	if err := db.QueryRow(fmt.Sprintf("SHOW CREATE TABLE `%s`.`%s`", esc(schema), esc(table))).Scan(&name, &ddl); err != nil {
		return "", fmt.Errorf("查询建表语句失败: %w", err)
	}
	return ddl + ";", nil
}

func quoteMySQL(name string) string {
	return "`" + strings.ReplaceAll(name, "`", "``") + "`"
}

// CollationInfo 排序规则（MySQL information_schema.COLLATIONS）
type CollationInfo struct {
	Name    string `json:"name"`
	Charset string `json:"charset"`
	Default bool   `json:"default"` // 是否为该字符集的默认排序规则
}

// ListCollations 全部排序规则，按字符集、名称排序；建库表单据此选字符集/排序规则
func ListCollations(db *sql.DB) ([]CollationInfo, error) {
	rows, err := db.Query(`SELECT COLLATION_NAME, CHARACTER_SET_NAME, IS_DEFAULT
		FROM information_schema.COLLATIONS
		ORDER BY CHARACTER_SET_NAME, COLLATION_NAME`)
	if err != nil {
		return nil, fmt.Errorf("查询排序规则失败: %w", err)
	}
	defer rows.Close()
	out := make([]CollationInfo, 0)
	for rows.Next() {
		var c CollationInfo
		var isDefault string
		if err := rows.Scan(&c.Name, &c.Charset, &isDefault); err != nil {
			return nil, fmt.Errorf("读取排序规则失败: %w", err)
		}
		c.Default = isDefault == "Yes"
		out = append(out, c)
	}
	return out, rows.Err()
}
