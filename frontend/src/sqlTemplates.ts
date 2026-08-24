import type {ColumnInfo} from './api'

export type SQLKind = 'select' | 'insert' | 'update' | 'delete'

// 按方言给标识符加引号（内嵌引号翻倍转义）：MySQL 用反引号，SQLite 用双引号
export function quoteIdent(name: string, mysql: boolean): string {
    return mysql
        ? '`' + name.replaceAll('`', '``') + '`'
        : '"' + name.replaceAll('"', '""') + '"'
}

function firstKeyColumn(cols: ColumnInfo[]): string {
    const pk = cols.find(c => c.key === 'PRI')
    return (pk ?? cols[0]).name
}

// 右键生成的 SQL 模板。insert/update 需要列信息，select/delete 只需要表名。
export function buildSQL(
    kind: SQLKind, table: string, mysql: boolean, cols: ColumnInfo[],
): string {
    const t = quoteIdent(table, mysql)
    switch (kind) {
        case 'select':
            return `SELECT *\nFROM ${t}\nLIMIT 100;`
        case 'insert':
            return `INSERT INTO ${t}\n  (${cols.map(c => quoteIdent(c.name, mysql)).join(', ')})\nVALUES\n  (${cols.map(() => '?').join(', ')});`
        case 'update':
            return `UPDATE ${t}\nSET\n  ${cols.filter(c => c.key !== 'PRI').map(c => `${quoteIdent(c.name, mysql)} = ?`).join(', ')}\nWHERE ${quoteIdent(firstKeyColumn(cols), mysql)} = ?;`
        case 'delete':
            return `DELETE FROM ${t}\nWHERE ${quoteIdent(firstKeyColumn(cols), mysql)} = ?;`
    }
}
