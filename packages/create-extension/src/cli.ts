#!/usr/bin/env node
import { runCreateExtensionCli } from "@spiritagent/extension-toolkit/scaffold";

process.exitCode = await runCreateExtensionCli(process.argv.slice(2));
