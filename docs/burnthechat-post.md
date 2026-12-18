# Burn The Chat submission draft: Longwave

> DRAFT. Not posted. Fill in the placeholders and check every claim against the repo before
> submitting (deadline Dec 20 2026, 11:59 PM PT).

**Name:** Longwave

**One-liner:** A generated UI that fits through a LoRa radio: OpenUI Lang sent one statement per
packet, rendered line by line on a handheld, with lost packets resent into the gaps.

**Track:** Renderer

**Repo:** https://github.com/gnanam1990/longwave  *(not created yet)*

**Teammates:** _TODO_

## What it is

When the phone network is gone, a camp base station can still reach handhelds over a LoRa mesh,
but only a couple of hundred bytes at a time. Longwave answers a handheld's question ("who hasn't
checked in?") with an OpenUI Lang screen and sends it one statement per packet. Because OpenUI
Lang hoists names, every packet is useful the moment it lands, packets can arrive in any order, and
a lost one is just a gap until the base station resends it.

- Every number on screen is computed by code; the model (optional live mode) only arranges
  components, and output with any number literal is rejected.
- The generated UI cannot act: the only action is navigating between five fixed screens.
- OpenUI 1.0 spec fixtures: Level 1 59/59, Level 2 12/12, and 58/58 shuffled, duplicated and
  reassembled over the simulated air.
- A typical screen is 9 to 11 packets, about 9 s of LongFast airtime (estimate).

**Honest limits:** built and tested over a simulated link only; no real radios, Meshtastic serial
and Web Serial untested on hardware; live Thesys mode not run; airtime is an estimate.

## Try it

```sh
corepack enable && pnpm install
pnpm demo
pnpm conformance
pnpm build && pnpm start   # http://127.0.0.1:8787
```

## 1-minute video script

| time | on screen | voice-over |
|---|---|---|
| 0:00–0:08 | Map of a ridge, no phone bars | "No signal on the ridge. A LoRa radio still reaches camp, a couple of hundred bytes at a time." |
| 0:08–0:18 | Page: press **Team** | "The handheld asks: who hasn't checked in? The base station answers with an OpenUI screen, one statement per packet." |
| 0:18–0:30 | Handheld screen growing line by line; packet log | "Each packet is a complete OpenUI statement, so the screen draws as packets land, in any order." |
| 0:30–0:42 | Tick **Pull the antenna**, red banner, untick, RESEND lines | "Lose packets and the screen shows the gap. The ack says what's missing, the base resends just those, and the screen completes." |
| 0:42–0:52 | Terminal: `pnpm conformance` 59/59, 12/12, 58/58 | "It passes the OpenUI 1.0 spec fixtures, and every one survives being shuffled and duplicated over the air." |
| 0:52–1:00 | README "What is not covered" | "Numbers come from code, never the model. Tested on a simulated link; real radios are next. Longwave." |
