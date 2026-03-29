declare module "better-sqlite3" {
  namespace Database {
    interface RunResult {
      changes: number;
      lastInsertRowid: number | bigint;
    }

    interface Statement {
      run(...params: unknown[]): RunResult;
      get(...params: unknown[]): unknown;
      all(...params: unknown[]): unknown[];
    }

    interface Database {
      pragma(source: string): unknown;
      exec(source: string): unknown;
      prepare(source: string): Statement;
      transaction<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R;
      close(): void;
    }
  }

  interface DatabaseConstructor {
    new (filename: string): Database.Database;
  }

  const Database: DatabaseConstructor;
  export default Database;
}
