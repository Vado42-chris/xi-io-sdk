#!/usr/bin/env node
import { runDataforgeIngestCli } from '../src/ingest.mjs';

const argv = process.argv.slice(2);
const exitCode = await runDataforgeIngestCli(argv);
process.exit(exitCode);
