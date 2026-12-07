import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export { Prisma, PrismaClient } from './generated/prisma/client.js';
export type {
  User, Session, Workspace, WorkspaceMember, Asset, AssetFile, Category, CustomField, AssetTemplate, Location,
  Booking, BookingItem, Inventory, InventoryItem, MaintenanceTask, MaintenanceRecord, Repair,
  LabelTemplate, LabelProfile, PrintAgent, Printer, PrintJob,
} from './generated/prisma/client.js';

export function createDatabase(connectionString: string) {
  const schema = new URL(connectionString).searchParams.get('schema') ?? 'public';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Ungültiger PostgreSQL-Schemaname.');
  const adapter = new PrismaPg(
    { connectionString, connectionTimeoutMillis: 5000, options: `-c search_path=${schema}` },
    { schema },
  );
  return new PrismaClient({ adapter });
}
