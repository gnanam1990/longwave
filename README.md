# Longwave

**A generated UI that fits through a LoRa radio.** A base station answers a question from a
handheld by writing an [OpenUI Lang](https://github.com/thesysdev/openui) program, and sends it
**one statement per packet** over a LoRa mesh. The handheld renders each packet as it lands, so the
screen grows a line at a time, and a lost packet leaves a gap that fills in when it is resent.

Burn The Chat buildathon, **Renderer** track.

![The Longwave page: a base station on the left, the handheld screen on the right after three lost packets were resent](docs/images/page.jpg)

> **Read this first.** Everything in this repository has been run over a **simulated** radio link
> only. No radio was attached while it was built. See [What is not covered](#what-is-not-covered).
> Do not transmit on real frequencies until you have checked your licence and local rules (see
> [Real radios](#real-radios-experimental-untested)).

## What OpenUI does here

OpenUI Lang is a small text language for UI: each line is `name = Component(args)`, and later
lines can refer to names defined anywhere in the program (hoisting). Longwave uses that property
as a radio protocol:

- **One statement per packet.** Each statement is cut out of the program exactly, so joining the
  packets gives back the same bytes. A packet that arrives early is simply a definition that the
  renderer resolves later; a missing one leaves a placeholder.
- **Streaming render.** The handheld runs `@openuidev/lang-core`'s parser and runtime on every new
  packet and redraws. Controls stay disabled until the message is complete.
- **Code computes, the model arranges.** Every number on screen comes from facts the base
  station computes (`f_water_total`, `f_team_overdue`, …) and appends as statements. The model, in
  live mode, only chooses and orders components that refer to those names. The validator rejects
  model output that contains a number literal, a digit inside a string (in any script), or an
  operator (arithmetic, comparison, ternary, member access): a figure can only be a bare fact name.
- **The generated UI cannot act.** It has no Query, Mutation or `@OpenUrl`. The one action allowed
  is `@ToAssistant("<screen>")` with one of five fixed screen names, which the handheld treats as
  *navigate to that screen*. It never moves money, signs, posts, books or writes data.

## Install

Requires Node 20 or later.

```sh
corepack enable
pnpm install
```

## Run it (no key, no radio)

```sh
pnpm demo                       # one question, packet #3 lost once, then resent
pnpm demo -- --clean            # no loss
pnpm demo -- --loss 0.3 --seed 7
pnpm demo -- --question "is there water?"
```

`pnpm demo` prints the packet log, what the handheld has on screen after each packet, the final
screen as text, and the estimated airtime. It writes `out/demo/screen.html`, `packets.json` and
`program.oui`. A copy of one run is in [docs/demo-output.txt](docs/demo-output.txt):

```
  3.37s  handheld   4 statements on screen  missing #3
  ...
  8.18s  base  <-   ack: has 10, missing #3
  8.18s  base  ->   #3    30 B deflate ack? RESEND
  8.82s  handheld   11 statements on screen  COMPLETE
Delivered: 11 packets, 1 resent, 1 lost on air, 9.3 s airtime (estimate), 2.6% of an hour's EU 868 duty-cycle budget
```

The web page shows the base station and the handheld side by side over the same simulated link:

```sh
pnpm build
pnpm start                      # http://127.0.0.1:8787
```

Press **Team** or **Weather**, then tick **Pull the antenna** while packets are on air. Lost
packets leave a red banner on the handheld; untick it and the base station resends them when
the handheld's ack says what is missing. Buttons on the handheld screen move between screens.

Other commands:

```sh
pnpm longwave send out/demo/program.oui   # send any .oui file through the simulated link
pnpm longwave prompt            # print the system prompt live mode would use
```

## Conformance

The OpenUI 1.0 spec fixtures (`thesysdev/openui` `spec/fixtures/1.0`, vendored with its MIT licence
in [vendor/openui-spec](vendor/openui-spec/SOURCE.md)) run three ways:

```sh
pnpm conformance
```

```
Level 1   59/59 pass
Level 2   12/12 pass
Over the air  58/58 pass
On air: 171 packets, 6069 source bytes -> 4893 payload bytes (81% incl. headers), ~105.8 s LongFast airtime (estimate)
```

- **Level 1**: each fixture renders to the expected tree.
- **Level 2**: interaction fixtures are driven through the handheld's own controls (an id that is
  not a drawn control of the right kind fails the case).
- **Over the air**: each renderable fixture is streamed into packets, shuffled with a fixed seed,
  every third packet duplicated, and must reassemble byte-for-byte and render complete.
  (The one validation-only fixture is not sent.)

`--verbose` shows the runtime messages from the error cases; `--report file.json` writes the
results. The last report is in [docs/conformance.json](docs/conformance.json).

Not applicable here: the 82/82 `@openuidev/react-ui` component coverage example. Longwave draws
its own 12-component library for a small screen and does not use React. It also does not port the
Rust `openui-lang` crate: the same JavaScript `lang-core` parser runs on both ends.

## Checks

```sh
pnpm lint
pnpm typecheck
pnpm test          # 78 tests
pnpm conformance
pnpm build
```

CI runs the same steps with OpenUI telemetry off (`DO_NOT_TRACK=1`, `OPENUI_TELEMETRY_DISABLED=1`).

## How a packet looks

Each packet is at most 233 bytes (a Meshtastic payload): a 4-byte header and a body.

| byte | bits |
|---|---|
| 0 | version (2) · ack · LAST · MORE · CONT · deflated · want-ack |
| 1 | message id |
| 2 | sequence number |
| 3 | library fingerprint (one byte of FNV-1a over the component library) |

The body is one statement, deflated with a preset dictionary built from the library's component
names and syntax when that is smaller, raw otherwise. A statement longer than one packet is split
with MORE/CONT flags. Only the LAST packet asks for an ack; the ack carries a bitmap of what
arrived, the base station resends what is missing, and on silence it resends the last packet
(three rounds at most). Duplicates and packets for an old message are dropped.

## Live mode (optional, untested)

Replay mode is the default and needs no key. To let a model arrange the screens:

```sh
GENERATION_MODE=live THESYS_API_KEY=... MODEL_NAME=... pnpm start
```

The base station calls `${MODEL_BASE_URL:-https://api.thesys.dev/v1}/chat/completions` with a
system prompt from `library.prompt()`, wraps the question as untrusted text, and checks the reply
with the parser and caps (2400 chars, 40 nodes, depth 6, no number literals, no unknown facts,
only `@ToAssistant` with a known screen). Anything that fails is replaced by the code-built screen,
labelled with the reason. The whole live answer is checked before the first packet goes out.
**This path was not run against the real API** while building, because it spends paid inference.

## Real radios (experimental, untested)

`src/radio/meshtastic.ts` speaks the Meshtastic serial stream API (framing `0x94 0xC3`, `ToRadio`
/ `FromRadio` protobufs on private port 300), written from the protobuf field numbers; it has
unit tests against byte vectors and a fake serial stream. The web page has a Web Serial
**Connect a Meshtastic radio** panel.

Neither has been tried with a radio. Before you try:

- Check that you are allowed to transmit: the band, power and duty cycle for your region and
  your licence. Airtime figures in this repo are estimates from the Semtech formula.
- Use two radios on a private channel, at low power, on your own bench.

## What is not covered

- **No real radios.** All runs used the simulated link (`src/radio/loopback.ts`), with seeded loss,
  reordering and duplication. Meshtastic serial and Web Serial are untested on hardware.
- **Airtime and duty cycle are estimates**, not measurements.
- **Live Thesys mode was not run** against the real API.
- **The question does not travel over the radio.** In the demo, the handheld's question reaches
  the base station directly; only the answer goes over the link.
- **One message at a time** per link; no mesh routing beyond what Meshtastic would do itself.
- **No encryption or authentication** of packets beyond what the radio channel provides. Any node
  on the channel and port could send the handheld a screen or a false ack. The handheld still only
  navigates to the five fixed screens, and the generated UI has no other actions, so the harm is
  spoofed content, but do not trust a screen more than you trust the channel key.
- The data is synthetic (Ridge Camp, three teams).

## Review

An independent review found no critical issues. Fixed from it, each with a test that failed first:
a malformed URL crashed the server; the validator let figures through inside strings and via
arithmetic on facts; a deflate bomb could inflate one packet to megabytes (now capped at 16 KiB per
statement); the ask route took requests from other origins and non-JSON bodies (now local
Host/Origin only, JSON only, one question at a time); a radio that rejected a send left the
sender hanging. Open: packets are not authenticated (above), and CI actions are pinned by tag.

## Layout

```
src/wire/       header, statement segmenting, deflate codec, packetizer and reassembler
src/link.ts     acks and resends
src/radio/      simulated link, airtime, Meshtastic serial framing
src/render/     lang-core session and the small-screen renderer
src/base/       facts, replay screens, live answer, output validator, HTTP server
src/conformance spec fixtures: Level 1, Level 2, over the air
web/            the page (base station + handheld)
```

## Licence

MIT, see [LICENSE](LICENSE). The vendored OpenUI spec fixtures are MIT, © Thesys
([vendor/openui-spec/LICENSE](vendor/openui-spec/LICENSE)).
