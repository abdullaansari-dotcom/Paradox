# SilentShield v2 · Demo script, part 1: the opening (Story pages 1–3)

Say it in your own words; the **bold** lines are the ones to land. Numbers in brackets are on screen, so point at them instead of memorising.
Time: about 2 minutes for these 3 pages.

---

## Page 1 · "Every meter keeps a secret." (the house with the smart meter)

> Good evening. We are Team PARADOX, and this is SilentShield, version 2.
>
> Our problem statement is protecting the city's data. We picked the electricity grid.
> Every house in Bengaluru is getting a smart meter. Every 15 minutes it sends how much electricity the house has used,
> and the company can switch the house ON or OFF remotely.
>
> Smart meters already exist. **The problem is not the meter. The problem is the message it sends.**
> If someone can read it, they know when you're home. If someone can change it, they change your bill.
> If someone can fake an OFF command, they switch off a hospital.
>
> So the question we answer is: **how do we lock and seal that message on a cheap chip, over a slow radio, for one crore meters?**
>
> In Round 1 we told you our weak spot: someone who physically steals a meter's key. **Today we closed it.**

*(press ↓)*

## Page 2 · "Open the box. The key is gone." (the cover opens slowly)

> First, the meter itself. Under this cover there is a tamper switch.
> The moment someone opens the box, the meter sends one last sealed alarm, and then **wipes its secret keys**.
> The gateway blocks that meter immediately.
> **So a stolen meter has nothing left to copy.**

*(press ↓)*

## Page 3 · "Why not HTTPS?" (the bars: 16 / 28 / 41 / 214 bytes)

> The first question everyone asks: HTTPS is secure, why not just use HTTPS?
>
> HTTPS is built for phones and laptops. Before it sends even one reading, it does a **handshake**:
> several messages back and forth and a certificate of a few kilobytes. Then TCP keeps acknowledging every packet.
>
> A meter sits on a **low-power radio**, often a mesh where meters relay for each other, and that data link is **paid per byte**.
> The meter wakes up, sends, and goes quiet again. It can't hold a conversation like that 96 times a day.
>
> Look at the bars. The same reading:
> as JSON over HTTPS it is **[214] bytes**; with DTLS, the lighter version of TLS, **[41] bytes** even without its handshake;
> **ours is [16] bytes.** Across one crore meters that is **[15] GB a day instead of [205]**.
>
> **We did not invent our own encryption.** We use AES-CCM, the same standard cipher used inside TLS, DTLS and Zigbee radios.
> **Same proven lock. We only built a much smaller envelope.**

*(press ↓ → "16 bytes")*

---

## Your doubts, answered (say these only if asked)

**"So we use HTTP instead of HTTPS?"**
No, and never say that on stage. We use **neither** on the meter. HTTP is a protocol for web pages. Our meter sends its own
16-byte sealed packet straight over the radio to the ward gateway. That packet is already encrypted and sealed by AES-CCM,
so it needs no HTTPS around it.

**"Are radio waves faster than HTTPS?"**
That comparison mixes up two different things. **The radio is the road. HTTPS is a heavy truck that can drive on any road.**
HTTPS could even run over the same radio. We send a small envelope on the same road instead of the truck.
So it isn't that radio is faster. It is that **we send 13× fewer bytes and skip the handshake**, so the radio is busy for much less time.

**"Is our encryption faster than HTTPS's encryption?"**
The math is the same family, AES, so the encryption of one message costs about the same. What we save is everything around it:
no handshake, no certificates, no TCP back-and-forth, and 13× fewer bytes on the air.
Measured on this laptop *(Proof page)*: checking one seal takes **[5.6] µs**, all 7 checks together **[32.5] µs**,
so one core handles about **[30,800] messages a second**. A 5,000-meter area needs about 6 a second, so we have **[5,544]× headroom**.

**"Could it be even faster?"**
Yes, honestly:
1. Real meter chips usually do AES **in hardware**, much faster than our Python.
2. The gateway can use more CPU cores, or the city can add more gateways. Each gateway is independent, so the system grows sideways.
3. But speed is not our bottleneck: we already have thousands of times the headroom. **The real cost is bytes on a paid, slow radio, and that's what we cut.**

**"Meters run on mains power. Why talk about battery?"**
Correct, the main constraint isn't battery. It is a **cheap chip** (little memory), a **slow, paid data link**
(every extra byte × one crore meters), and **gateway load**. Power still matters for the radio module and for the backup
battery during a power cut, and fewer bytes means less radio time either way.

**"What about the link from the gateway to the control room?"**
That's one connection per gateway, not one per meter, so a standard secure link is fine there. The heavy cost only hurts
when it's multiplied by every meter, which is exactly the part we made small.

---

## Words to use / avoid

| Say | Don't say |
|---|---|
| "standard encryption (AES-CCM), our own small packet" | "our own encryption" |
| "low-power radio" / "RF mesh" | "FM radio" |
| "the seal is 4 bytes = 32 bits" | "4 bits" |
| "kWh" for energy | "watts" for energy used |
| "we don't use HTTPS on the meter" | "we use HTTP" |
