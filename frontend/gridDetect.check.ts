// gridDetect 自检：node gridDetect.check.ts（Node 23+ 原生剥类型直接跑）。
// 放在 src 外，tsc/vite 都不会编译它；改了 gridDetect 后跑一次即可。
import {detectSingleTable, unquoteIdent} from './src/components/gridDetect.ts'

let fails = 0
// 键序无关的序列化（只比内容不比属性顺序）
function canon(v: unknown): string {
    if (v !== null && typeof v === 'object') {
        return '{' + Object.keys(v as Record<string, unknown>).sort()
            .map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',') + '}'
    }
    return JSON.stringify(v)
}
function eq(name: string, actual: unknown, expected: unknown) {
    if (canon(actual) !== canon(expected)) {
        fails++
        console.error(`✗ ${name}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
    }
}

eq('裸表名', detectSingleTable('select * from t'), {table: 't'})
eq('where/order/limit 与收尾分号', detectSingleTable('SELECT id, name FROM users WHERE id > 3 ORDER BY id LIMIT 5;'), {table: 'users'})
eq('反引号库名表名（含空格与转义）', detectSingleTable('select * from `my db`.`my table` where x = 1'), {db: 'my db', table: 'my table'})
eq('表别名', detectSingleTable('select t.* from demo t where t.id = 1'), {table: 'demo'})
eq('字符串字面量里的 join 不误判', detectSingleTable("select a from t where note = 'has join inside'"), {table: 't'})
eq('join 拒绝', detectSingleTable('select a from t1 left join t2 on t1.id = t2.id'), null)
eq('逗号多表拒绝', detectSingleTable('select a from t1, t2'), null)
eq('FROM 子查询拒绝', detectSingleTable('select a from (select * from t) x'), null)
eq('union 拒绝', detectSingleTable('select a from t union all select b from u'), null)
eq('非 select 拒绝', detectSingleTable('update t set a = 1'), null)
eq('去引号', [unquoteIdent('`a``b`'), unquoteIdent('"c""d"'), unquoteIdent('[x]'), unquoteIdent('plain')], ['a`b', 'c"d', 'x', 'plain'])

if (fails > 0) {
    console.error(`${fails} 项失败`)
    process.exit(1)
}
console.log('gridDetect 自检通过')
