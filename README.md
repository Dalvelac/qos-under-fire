# QoS Under Fire

## LIVE DEMO: https://danielalves.xyz/qos

[QoS Under Fire](https://danielalves.xyz/qos) compares FIFO, static and adaptive scheduling under congestion. The model describes a hypothetical network and cannot estimate real website failure thresholds.

## Run the lab

With Node.js 22 or later, run `npm ci` and `npm run dev`. Open `http://localhost:3000`. Start **Present** for the guided demo. The left and right arrow keys move between steps, Space toggles playback, and Escape exits. **Experiments** runs reproducible comparisons, imports and exports configurations, replays a run in the monitor, and exports results as CSV or JSON. The **Model** view explains equations and substitutes current values.

For the live lab, select **A** to record the baseline, **B** to add synthetic load, then **C** to apply **Adaptive QoS** while the load continues. Inspect the timeline for changes to the web reservation. For a fixed reservation, choose **Static QoS** in the Network B policy menu. Select C again to restore Adaptive QoS. Select **D** to move the slow link upstream. D starts both paths from the same empty state. The upstream FIFO queue sits before Network B’s adaptive router. In the monitor, **Run FIFO vs. Adaptive QoS** runs a paired reference comparison with the default local bottleneck, seed 42 and 16 seconds of load. The live metric cards wait for a complete second after a configuration change. The other presets start Network B on Adaptive QoS and give examples of bursts, server or connection limits, and recovery. Configuration shows the profile's link capacity parameters. In D the topology shows their exchanged positions.

`npm run build` and `npm run start` serve the production build. The lab adds no environment variables, npm packages, or server endpoints. The existing Vercel project uses the regular portfolio build.

## Model

A seeded generator creates the same order of web and background arrivals for both paths. Each tick lasts 10 ms and each synthetic network job represents a 1,500-byte packet equivalent. Link capacities are integer packet slots per tick, with one slot per tick equivalent to 1.2 Mb/s. Upstream FIFO forwards to the edge router. The router sends web jobs to the server and background jobs out of the web path. The server has a separate service rate and a finite waiting queue. The connection scenario limits server admission to three pending jobs as an approximation of a connection pool. A rejected server admission returns a simulated 503 after the fixed return delay.

Every tick expires old jobs, serves existing work up to capacity, and admits newly arrived jobs into the new space. This gives `Q′ = Q + admitted − served − expired` with `0 ≤ Q′ ≤ B`. FIFO queues hold at most 220 packets, and the router's classified queues allow up to 120 web and 100 background packets. A live policy switch retains queued packets and applies class limits to future admissions. Jobs reaching the HTTP deadline at 360 ms cannot succeed. Successful HTTP time includes upstream service, edge service, server processing and a fixed 20 ms propagation and response budget. The minimum successful latency is 50 ms. The RTT estimate excludes server waiting and service and uses the same fixed propagation and return budget.

The offered load ratio is `ρ = λ/μ`; measured utilization is served work divided by time-slot capacity. For a stable single M/M/1 queue, `W = 1/(μ−λ)` requires `λ < μ`, Poisson arrivals, an exponential service distribution and an infinite queue. The course's Lab 02 derives this reference. The inspector displays it for context. Real simulated outcomes use slotted service, correlated bursts and finite buffers. [QoS & QoE Lab 02](https://github.com/jrozhon/qos/tree/main/qos-02)

### Policies

- **FIFO** shares the entire edge queue in arrival order.
- **Static** reserves `floor(edge slots × 0.35)` per tick for web traffic, with a minimum of one slot. Background uses the remaining budget and classes may borrow unused capacity, within the configured shaping cap.
- **Adaptive** starts at 35%. It raises the web target by 15 percentage points when two consecutive one-second windows indicate pressure. The controller checks local web drops and peak web queue length, using a lower queue threshold when HTTP P95 exceeds the SLO. It lowers the target after four quiet windows. It waits at least two seconds between changes and caps the target at 80%.
- **Strict priority** serves web work first. **Round robin** shares slots between two backlogged classes in equal batches per tick, with the same borrowing and shaping rule as the static policy.
- All classified policies use the simulator's known class tag. Background policing uses a token bucket with rate `floor(0.9 × edge slots)` per tick and depth of three refills. The queue also shapes the outgoing background class at that per-tick rate. The bucket decides admission, while shaping defers service until a later slot. Classification and traffic conditioning follow the concepts in [RFC 2475](https://www.rfc-editor.org/rfc/rfc2475.html) and [RFC 3290](https://www.rfc-editor.org/rfc/rfc3290.html).

### Metrics and methodology

Throughput is serviced packets per time window converted into Mb/s. Goodput counts only bytes represented by successful requests. The live success and loss denominators count resolved web jobs. Experiments drain for one deadline and use a fully resolved cohort for those metrics. Network packet loss in this abstraction is the share of web jobs dropped at either network queue. A dropped job is one lost equivalent packet. Queued expirations and application 503s are distinct outcomes. The experiments count background delivery separately so the cost of protecting the web class stays visible.

P95 is the nearest-rank percentile of successful HTTP times. HTTP jitter is the mean absolute difference between consecutive successful HTTP latencies in completion order. These figures describe a simulated application transaction. The IP packet delay variation metric has a different scope. [RFC 3393](https://www.rfc-editor.org/rfc/rfc3393.html)

The simulated preview uses web jobs from the same stream rather than adding load. HTML must succeed before CSS, content and a project image request can start. Dropped network jobs appear as timeouts at the deadline. The default HTML probe runs every two simulated seconds, and availability measures time with a successful latest HTML probe. The monitor keeps the last eight completed page visits and shows where a timed-out HTML request was dropped or expired when the queue is known. Changing the scenario or Network B policy restarts the paired previews on the same page and clears their displayed visit history. A successful HTML response can coexist with partial page content. P95 alone can also look acceptable when many requests fail.

The default SLOs are HTTP P95 under 200 ms, at least 99% HTTP success, and web packet loss under 1%. A missing measurement is unevaluated. The model assumes equal packet sizes, accurate traffic classification, a single forward path and a fixed return budget. It approximates connection capacity and omits TCP retransmissions, multi-packet requests, downstream bottlenecks and a separate database. The live charts retain 90 samples. Experiments process at most 60 seconds of load and yield to the browser between one-second batches.

## Verify the engine

Run the test suite from the repository with its existing TypeScript compiler and Node's test runner.

```sh
QOS_TEST_DIR=$(mktemp -d)
./node_modules/.bin/tsc --target es2022 --module commonjs --moduleResolution node \
    --strict --skipLibCheck --outDir "$QOS_TEST_DIR" src/app/engine.test.ts
node --test "$QOS_TEST_DIR/engine.test.js"
```
