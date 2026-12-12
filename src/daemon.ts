import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { serve } from './server.ts'

// Private child entry point. The parent has already parsed the command.
// The same endpoint validation and server scope handle foreground "serve".
NodeRuntime.runMain(serve(process.argv[2] ?? ''))
