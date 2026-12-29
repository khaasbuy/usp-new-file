import dotenv from 'dotenv';
dotenv.config();

import { DB_PATH, getDb, syncDocumentSequences, verifyLiveDatabaseIntegrity } from '../server/db';
import { seedInitialData } from '../server/seed';
import { syncEnvAdminAccount } from '../server/auth';

const db = getDb();
seedInitialData();
syncDocumentSequences(db);
syncEnvAdminAccount();

const integrity = verifyLiveDatabaseIntegrity();
console.log('US Printings ERP — Database initialized successfully');
console.log(`  Database path : ${DB_PATH}`);
console.log(`  File size     : ${(integrity.size_bytes / 1024).toFixed(1)} KB`);
console.log(`  Integrity     : ${integrity.status}`);
process.exit(integrity.ok ? 0 : 1);
