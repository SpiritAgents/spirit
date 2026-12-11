#!/usr/bin/env node
/**
 * create-extension bin (npm create @spiritagent/extension). Delegates directly
 * to @spiritagent/extension-toolkit/scaffold.
 */

import { runCreateExtensionCli } from "@spiritagent/extension-toolkit/scaffold";

process.exitCode = await runCreateExtensionCli(process.argv.slice(2));
