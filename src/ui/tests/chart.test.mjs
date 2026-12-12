import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Effect } from 'effect'
import { makeChartLoader } from '../chart.ts'
import { coverage } from '../cartography.ts'

test(
  'new centers retire in-flight geography and failed workers release their scope',
  { timeout: 3000 },
  async (t) => {
    const original = globalThis.Worker
    const requests = []
    const results = []
    t.after(() => {
      if (original === undefined) delete globalThis.Worker
      else globalThis.Worker = original
    })
    globalThis.Worker = class {
      postMessage(request) {
        this.request = request
        requests.push(this)
      }
      terminate() {
        this.stopped = true
      }
    }
    const bounds = coverage(1080, 720)
    const settle = () => Effect.promise(() => new Promise((resolve) => setImmediate(resolve)))
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const load = yield* makeChartLoader()
          const record = (result) => results.push(result)
          const start = (lon) => load({ lat: 45, lon }, bounds, record, record, false)
          start(12)
          yield* settle()
          start(15)
          yield* settle()
          assert.equal(requests[0].stopped, true)
          requests[0].onmessage({ data: 'old chart' })
          requests[1].onmessage({ data: 'current chart' })
          yield* settle()
          assert.equal(requests[1].stopped, true)
          start(18)
          yield* settle()
          requests[2].onerror()
          yield* settle()
          assert.equal(requests[2].stopped, true)
          assert.deepEqual(results, ['current chart', 'Offline chart unavailable'])
          start(21)
          yield* settle()
          assert.equal(requests[3].request.center.lon, 21)
        })
      )
    )
    assert.equal(requests[3].stopped, true)
  }
)
