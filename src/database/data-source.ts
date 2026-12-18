import 'reflect-metadata';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { User } from '../users/user.entity';
import {
  LikedItem,
  WatchProgress,
  WatchlistItem,
} from '../library/library.entities';
import { Ad, AdSettings } from '../ads/ad.entity';

/**
 * Single source of truth for the database schema. Used by the app (see
 * app.module.ts) and by the TypeORM CLI to generate/run migrations:
 *   pnpm migration:generate src/database/migrations/<Name>
 *   pnpm migration:run
 */
export function dataSourceOptions(
  env: NodeJS.ProcessEnv = process.env,
): DataSourceOptions {
  return {
    type: 'postgres',
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT) || 5432,
    username: env.DB_USER || 'ako',
    password: env.DB_PASSWORD || 'ako_dev_password',
    database: env.DB_NAME || 'ako_film',
    entities: [User, WatchProgress, WatchlistItem, LikedItem, Ad, AdSettings],
    // Compiled JS in dist/ at runtime; the CLI points at the same folder.
    migrations: [__dirname + '/migrations/*.{js,ts}'],
    migrationsTableName: 'migrations',
    // Schema changes only through migrations — never auto-sync.
    synchronize: false,
  };
}

export default new DataSource(dataSourceOptions());
