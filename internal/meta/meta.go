// Package meta 提供对象树所需的方言元数据查询：
// MySQL 走 information_schema，PG 走 pg_catalog，SQLite 走 sqlite_master / PRAGMA。
package meta

import (
	"database/sql"
	"errors"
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

// ListDatabases 列库。SQLite 单文件库固定返回 ["main"]；
// PG 列当前库下用户可见的 schema（对象树第二层即 schema）
func ListDatabases(db *sql.DB, dsType datasource.Type) ([]string, error) {
	if dsType == datasource.TypeSQLite {
		return []string{"main"}, nil
	}
	if dsType == datasource.TypePostgres {
		rows, err := db.Query(`SELECT nspname FROM pg_catalog.pg_namespace
			WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
			ORDER BY nspname`)
		if err != nil {
			return nil, fmt.Errorf("查询库列表失败: %w", err)
		}
		defer rows.Close()
		return scanStrings(rows, "库列表")
	}
	rows, err := db.Query(`SELECT schema_name FROM information_schema.schemata ORDER BY schema_name`)
	if err != nil {
		return nil, fmt.Errorf("查询库列表失败: %w", err)
	}
	defer rows.Close()
	return scanStrings(rows, "库列表")
}

// scanStrings 单列字符串结果集的通用收尾：空切片防 JSON null、透传行错误
func scanStrings(rows *sql.Rows, what string) ([]string, error) {
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("读取%s失败: %w", what, err)
		}
		out = append(out, name)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取%s失败: %w", what, err)
	}
	return out, nil
}

// ListTables 列指定库（PG 为 schema）下的表与视图（按名称排序）。SQLite 忽略 schema（单库）。
func ListTables(db *sql.DB, dsType datasource.Type, schema string) ([]TableInfo, error) {
	var rows *sql.Rows
	var err error
	switch dsType {
	case datasource.TypeSQLite:
		rows, err = db.Query(`SELECT name, type FROM sqlite_master
			WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\_%' ESCAPE '\'
			ORDER BY name`)
	case datasource.TypePostgres:
		// relkind: r=表 p=分区表 v=视图 m=物化视图；注释只有 pg_class 这边有，information_schema 不带
		rows, err = db.Query(`SELECT c.relname,
				CASE WHEN c.relkind IN ('v','m') THEN 'VIEW' ELSE 'BASE TABLE' END,
				COALESCE(pg_catalog.obj_description(c.oid, 'pg_class'), '')
			FROM pg_catalog.pg_class c
			JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m')
			ORDER BY c.relname`, schema)
	default:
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

// ListColumns 列出表的列（按定义顺序）。SQLite 忽略 schema；
// PG 走 pg_attribute（information_schema 的列信息拼不出完整类型，注释也只有这边有）
func ListColumns(db *sql.DB, dsType datasource.Type, schema, table string) ([]ColumnInfo, error) {
	var rows *sql.Rows
	var err error
	switch dsType {
	case datasource.TypeSQLite:
		// 表名来自本包 ListTables 的结果，仍做引号转义防注入
		q := fmt.Sprintf(`PRAGMA table_info("%s")`, strings.ReplaceAll(table, `"`, `""`))
		rows, err = db.Query(q)
	case datasource.TypePostgres:
		rows, err = db.Query(`SELECT a.attname,
				pg_catalog.format_type(a.atttypid, a.atttypmod),
				NOT a.attnotnull,
				EXISTS (SELECT 1 FROM pg_catalog.pg_index i
					WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)),
				pg_catalog.pg_get_expr(d.adbin, d.adrelid),
				CASE WHEN a.attidentity <> '' OR a.attgenerated <> '' THEN 'auto_increment' ELSE '' END,
				COALESCE(pg_catalog.col_description(a.attrelid, a.attnum), '')
			FROM pg_catalog.pg_attribute a
			LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
			WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
			ORDER BY a.attnum`, qualifiedPG(schema, table))
	default:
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
		} else if dsType == datasource.TypePostgres {
			var isPk bool
			if err := rows.Scan(&c.Name, &c.Type, &c.Nullable, &isPk, &def, &c.Extra, &c.Comment); err != nil {
				return nil, fmt.Errorf("读取列信息失败: %w", err)
			}
			if isPk {
				c.Key = "PRI"
			}
		} else {
			var nullable string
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

// TableColumns 一次取全库（PG 为 schema）「表→列名」映射，SQL 编辑器补全用。
// MySQL/PG 一条目录查询取齐（远程库避免逐表往返）；SQLite 逐表 PRAGMA（本地快）。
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
	q := `SELECT table_name, column_name FROM information_schema.columns
		WHERE table_schema = ? ORDER BY table_name, ordinal_position`
	args := []any{schema}
	if dsType == datasource.TypePostgres {
		q = `SELECT c.relname, a.attname
			FROM pg_catalog.pg_attribute a
			JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
			JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = $1 AND a.attnum > 0 AND NOT a.attisdropped
				AND c.relkind IN ('r','p','v','m')
			ORDER BY c.relname, a.attnum`
		args = []any{schema}
	}
	rows, err := db.Query(q, args...)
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
// MySQL 走 information_schema.statistics（支持参数化）；SQLite 走 PRAGMA index_list + index_info；
// PG 走 pg_index（表达式索引列显示为 "(表达式)"）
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
	if dsType == datasource.TypePostgres {
		rows, err := db.Query(`SELECT i.relname, x.indisunique, x.indisprimary, am.amname, a.attname
			FROM pg_catalog.pg_index x
			JOIN pg_catalog.pg_class c ON c.oid = x.indrelid
			JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
			JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
			JOIN pg_catalog.pg_am am ON am.oid = i.relam
			CROSS JOIN LATERAL unnest(x.indkey) WITH ORDINALITY AS k(attnum, ord)
			LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
			WHERE n.nspname = $1 AND c.relname = $2
			ORDER BY i.relname, k.ord`, schema, table)
		if err != nil {
			return nil, fmt.Errorf("查询索引失败: %w", err)
		}
		defer rows.Close()
		var order []string
		byName := map[string]*IndexInfo{}
		for rows.Next() {
			var name string
			var unique, primary bool
			var idxType string
			var col sql.NullString
			if err := rows.Scan(&name, &unique, &primary, &idxType, &col); err != nil {
				return nil, fmt.Errorf("读取索引失败: %w", err)
			}
			ix := byName[name]
			if ix == nil {
				ix = &IndexInfo{Name: name, Unique: unique, Primary: primary, Type: idxType}
				byName[name] = ix
				order = append(order, name)
			}
			colName := "(表达式)"
			if col.Valid && col.String != "" {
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
	if dsType == datasource.TypePostgres {
		rows, err := db.Query(`SELECT con.conname, sa.attname, rn.nspname, rt.relname, ra.attname
			FROM pg_catalog.pg_constraint con
			JOIN pg_catalog.pg_class st ON st.oid = con.conrelid
			JOIN pg_catalog.pg_namespace sn ON sn.oid = st.relnamespace
			JOIN pg_catalog.pg_class rt ON rt.oid = con.confrelid
			JOIN pg_catalog.pg_namespace rn ON rn.oid = rt.relnamespace
			CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS ck(attnum, ord)
			JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS fk(attnum, ord) ON fk.ord = ck.ord
			JOIN pg_catalog.pg_attribute sa ON sa.attrelid = st.oid AND sa.attnum = ck.attnum
			JOIN pg_catalog.pg_attribute ra ON ra.attrelid = rt.oid AND ra.attnum = fk.attnum
			WHERE con.contype = 'f' AND sn.nspname = $1 AND st.relname = $2
			ORDER BY con.conname, ck.ord`, schema, table)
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
// 视图用 information_schema.views（SHOW CREATE VIEW 的返回列数随版本变化，不便 Scan）；
// PG 没有 SHOW CREATE TABLE，用目录信息合成等价 DDL（列/主键/外键/索引/注释）
func TableDDL(db *sql.DB, dsType datasource.Type, schema, table string) (string, error) {
	if dsType == datasource.TypeSQLite {
		var ddl sql.NullString
		if err := db.QueryRow(`SELECT sql FROM sqlite_master WHERE type IN ('table','view') AND name = ?`, table).Scan(&ddl); err != nil {
			return "", fmt.Errorf("查询建表语句失败: %w", err)
		}
		return ddl.String + ";", nil
	}
	if dsType == datasource.TypePostgres {
		return tableDDLPG(db, schema, table)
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

// tableDDLPG 合成 PG 的建表语句：视图用 pg_get_viewdef；表按列/主键/外键/索引/注释拼装
func tableDDLPG(db *sql.DB, schema, table string) (string, error) {
	qualified := qualifiedPG(schema, table)
	var relkind string
	var viewDef sql.NullString
	err := db.QueryRow(`SELECT c.relkind, pg_catalog.pg_get_viewdef(c.oid, true)
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('v','m')`, schema, table).
		Scan(&relkind, &viewDef)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("查询对象类型失败: %w", err)
	}
	if err == nil {
		kind := "VIEW"
		if relkind == "m" {
			kind = "MATERIALIZED VIEW"
		}
		return fmt.Sprintf("CREATE %s %s AS\n%s;", kind, qualified, viewDef.String), nil
	}

	// 列：类型/非空/默认值/自增（identity）/生成列/注释一次取齐
	type pgCol struct {
		name      string
		typ       string
		notNull   bool
		def       sql.NullString
		identity  string
		generated bool
		comment   string
	}
	rows, err := db.Query(`SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull,
			pg_catalog.pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated <> '',
			COALESCE(pg_catalog.col_description(a.attrelid, a.attnum), '')
		FROM pg_catalog.pg_attribute a
		LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
		WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
		ORDER BY a.attnum`, qualified)
	if err != nil {
		return "", fmt.Errorf("查询列信息失败: %w", err)
	}
	defer rows.Close()
	var cols []pgCol
	for rows.Next() {
		var c pgCol
		if err := rows.Scan(&c.name, &c.typ, &c.notNull, &c.def, &c.identity, &c.generated, &c.comment); err != nil {
			return "", fmt.Errorf("读取列信息失败: %w", err)
		}
		cols = append(cols, c)
	}
	if err := rows.Err(); err != nil {
		return "", fmt.Errorf("读取列信息失败: %w", err)
	}
	if len(cols) == 0 {
		return "", fmt.Errorf("表 %s 不存在或没有可见列", qualified)
	}

	var lines []string
	var colComments []string
	for _, c := range cols {
		line := quotePG(c.name) + " " + c.typ
		if c.notNull {
			line += " NOT NULL"
		}
		switch {
		case c.identity == "a":
			line += " GENERATED ALWAYS AS IDENTITY"
		case c.identity == "d":
			line += " GENERATED BY DEFAULT AS IDENTITY"
		case c.generated && c.def.Valid:
			line += fmt.Sprintf(" GENERATED ALWAYS AS (%s) STORED", c.def.String)
		case c.def.Valid:
			line += " DEFAULT " + c.def.String
		}
		lines = append(lines, "  "+line)
		if c.comment != "" {
			colComments = append(colComments,
				fmt.Sprintf("COMMENT ON COLUMN %s.%s IS '%s';", qualified, quotePG(c.name), escSQL(c.comment)))
		}
	}

	// 主键/唯一/CHECK/外键约束统一从 pg_constraint 取完整定义（含跨 schema 前缀、
	// ON DELETE/UPDATE 动作与 NOT VALID），漏掉任何一个照抄重建都会静默丢完整性。
	// pg_get_constraintdef 不带约束名，非主键约束手动拼上（pg_dump 同款做法）
	type constraint struct {
		contype string
		name    string
		def     string
	}
	conRows, err := db.Query(`SELECT con.contype::text, con.conname, pg_catalog.pg_get_constraintdef(con.oid, true)
		FROM pg_catalog.pg_constraint con
		JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2 AND con.contype IN ('p','u','f','c')
		ORDER BY CASE con.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'f' THEN 2 ELSE 3 END, con.conname`, schema, table)
	if err != nil {
		return "", fmt.Errorf("查询约束失败: %w", err)
	}
	defer conRows.Close()
	var cons []constraint
	for conRows.Next() {
		var c constraint
		if err := conRows.Scan(&c.contype, &c.name, &c.def); err != nil {
			return "", fmt.Errorf("读取约束失败: %w", err)
		}
		cons = append(cons, c)
	}
	if err := conRows.Err(); err != nil {
		return "", fmt.Errorf("读取约束失败: %w", err)
	}
	for _, c := range cons {
		if c.contype == "p" {
			lines = append(lines, "  "+c.def)
		} else {
			lines = append(lines, fmt.Sprintf("  CONSTRAINT %s %s", quotePG(c.name), c.def))
		}
	}

	var b strings.Builder
	createTail := ""
	// 分区表的分区键不在列定义里，漏了会重建成语义完全不同的普通表
	if relkind == "" {
		if err := db.QueryRow(`SELECT c.relkind::text, COALESCE(pg_catalog.pg_get_partkeydef(c.oid), '')
			FROM pg_catalog.pg_class c
			JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'p'`, schema, table).Scan(&relkind, &createTail); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", fmt.Errorf("查询分区键失败: %w", err)
		}
		if relkind == "p" {
			createTail = " " + createTail
		} else {
			createTail = ""
		}
	}
	fmt.Fprintf(&b, "CREATE TABLE %s (\n%s\n)%s;", qualified, strings.Join(lines, ",\n"), createTail)

	// 表注释与列注释
	var tblComment sql.NullString
	if err := db.QueryRow(`SELECT COALESCE(pg_catalog.obj_description(c.oid, 'pg_class'), '')
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2`, schema, table).Scan(&tblComment); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("查询表注释失败: %w", err)
	}
	if tblComment.String != "" {
		fmt.Fprintf(&b, "\nCOMMENT ON TABLE %s IS '%s';", qualified, escSQL(tblComment.String))
	}
	for _, cc := range colComments {
		b.WriteString("\n" + cc)
	}

	// 约束支撑索引（主键/唯一约束背后的索引）已在表体里，只补独立索引
	idxRows, err := db.Query(`SELECT pg_catalog.pg_get_indexdef(i.oid)
		FROM pg_catalog.pg_index x
		JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
		JOIN pg_catalog.pg_class c ON c.oid = x.indrelid
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		LEFT JOIN pg_catalog.pg_constraint con ON con.conindid = i.oid
		WHERE n.nspname = $1 AND c.relname = $2 AND NOT x.indisprimary AND con.oid IS NULL
		ORDER BY i.relname`, schema, table)
	if err != nil {
		return "", fmt.Errorf("查询索引失败: %w", err)
	}
	defer idxRows.Close()
	for idxRows.Next() {
		var def string
		if err := idxRows.Scan(&def); err != nil {
			return "", fmt.Errorf("读取索引失败: %w", err)
		}
		b.WriteString("\n" + def + ";")
	}
	if err := idxRows.Err(); err != nil {
		return "", fmt.Errorf("读取索引失败: %w", err)
	}
	return b.String(), nil
}

// qualifiedPG schema 限定的双引号标识符（元数据查询按 regclass 解析表用）
func qualifiedPG(schema, table string) string {
	return quotePG(schema) + "." + quotePG(table)
}

func quotePG(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

// escSQL 字符串字面量转义（PG 标准行为：单引号双写，反斜杠无特殊含义）
func escSQL(s string) string {
	return strings.ReplaceAll(s, "'", "''")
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
