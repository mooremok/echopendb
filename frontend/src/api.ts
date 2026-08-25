import {
    AiChat,
    AiStop,
    BuildDataChanges,
    BuildDbUser,
    BuildTableDDL,
    DeleteDataSource,
    DeleteSkill,
    ExecuteSQL,
    GetAiChatState,
    GetAiSettings,
    GetTableDDL,
    GetTableInfo,
    ListCollations,
    ListColumns,
    ListDataSources,
    ListDatabases,
    ListSkills,
    ListTableColumns,
    ListTables,
    PickSQLiteFile,
    SaveAiChatState,
    SaveAiSettings,
    SaveDataSource,
    SaveSkill,
    TestDataSource,
    WriteClientLog,
} from '../wailsjs/go/main/App'
import {ai, datasource, ddl, meta, sqlrun} from '../wailsjs/go/models'

export type DataSource = datasource.DataSource
export type TableInfo = meta.TableInfo
export type ColumnInfo = meta.ColumnInfo
export type IndexInfo = meta.IndexInfo
export type TableDetail = meta.TableDetail
export type CollationInfo = meta.CollationInfo
export type StmtResult = sqlrun.StmtResult
export const AiSettings = ai.Settings
export type AiSettings = ai.Settings
export const AiSkill = ai.Skill
export type AiSkill = ai.Skill
export {datasource, meta, ddl, ai}
export {EventsOn} from '../wailsjs/runtime'

// wails 桥接把 Go 错误拒绝为 Error 对象或字符串，统一取纯文本，避免「Error:」前缀
export function errMsg(e: unknown): string {
    return e instanceof Error ? e.message : String(e)
}

// 前端日志落盘（%APPDATA%/echopendb/client.log）。
// 浏览器直开时没有 wails 桥会抛错，这里捕获丢弃——日志写不进去时不能再抛，否则会递归。
export async function writeClientLog(msg: string): Promise<void> {
    try {
        await WriteClientLog(msg)
    } catch {
        // 日志系统自身失败只能放弃
    }
}

export const api = {
    listDataSources: ListDataSources,
    saveDataSource: SaveDataSource,
    deleteDataSource: DeleteDataSource,
    testDataSource: TestDataSource,
    pickSQLiteFile: PickSQLiteFile,
    listDatabases: ListDatabases,
    listTables: ListTables,
    listTableColumns: ListTableColumns,
    listColumns: ListColumns,
    executeSQL: ExecuteSQL,
    getTableInfo: GetTableInfo,
    buildTableDDL: BuildTableDDL,
    buildDataChanges: BuildDataChanges,
    buildDbUser: BuildDbUser,
    listCollations: ListCollations,
    getAiSettings: GetAiSettings,
    saveAiSettings: SaveAiSettings,
    getAiChatState: GetAiChatState,
    saveAiChatState: SaveAiChatState,
    listSkills: ListSkills,
    saveSkill: SaveSkill,
    deleteSkill: DeleteSkill,
    getTableDDL: GetTableDDL,
    aiChat: AiChat,
    aiStop: AiStop,
}
