export type SQLKind = 'select' | 'insert' | 'update' | 'delete'

// 按方言给标识符加引号（内嵌引号翻倍转义）：MySQL 用反引号，SQLite 用双引号
export function quoteIdent(name: string, mysql: boolean): string {
    return mysql
        ? '`' + name.replaceAll('`', '``') + '`'
        : '"' + name.replaceAll('"', '""') + '"'
}

// 右键生成的 SQL 模板。除 SELECT 外都故意不完整：涉及哪些字段、条件是什么只有用户知道，
// 占位符写清楚要填什么，让用户在编辑器里补全（也因此不依赖拉取列信息，生成即得）
export function buildSQL(kind: SQLKind, table: string, mysql: boolean): string {
    const t = quoteIdent(table, mysql)
    const q = (s: string) => quoteIdent(s, mysql)
    switch (kind) {
        case 'select':
            return `SELECT *\nFROM ${t}\nLIMIT 100;`
        case 'insert':
            return `INSERT INTO ${t} (\n  ${q('字段1')}, ${q('字段2')}\n)\nVALUES (\n  '值1', '值2'\n);`
        case 'update':
            return `UPDATE ${t}\nSET ${q('字段')} = '值'\nWHERE ${q('条件字段')} = '条件值';`
        case 'delete':
            return `DELETE FROM ${t}\nWHERE ${q('条件字段')} = '条件值';`
    }
}
