# Ayaka chat: design brief

Setting: a **cozy late-night desk corner**, with a real-time 3D avatar.
Stack: Next.js static site + react-three-fiber on Cloudflare; FastAPI + model on Modal. Chats stay in the browser.

## Avatar

- 3D **VRM 1.0**, rendered with `@pixiv/three-vrm`
- Made in **VRoid Studio** from presets and sliders. A built-in VRoid sample avatar is fine for the prototype.

## Palette

| Use | Color |
|---|---|
| Walls (muted plum-slate) | `#1E1D2B` |
| Window gradient (deep indigo) | `#14192E` → `#252C4E` |
| Desk lamp, key light (warm amber) | `#FFB56B` |
| Accents (peach-rose) | `#F29CAE` |
| Rim light (moonlit periwinkle) | `#7F95D1` |
| Chat surface (frosted dusk) | `rgba(20, 22, 36, 0.72)` |
| Text (warm off-white) | `#F4EFEA` |
| Secondary text (cool ash) | `#9CA3B8` |
| Crisis-mode lamp (warm neutral) | `#EADCC9` |

## Lighting

Hemisphere/ambient fill, one warm lamp point light, one cool directional rim light from the window. Optional light dust motes.

## Layout

**Desktop (≥1024px):** full-bleed room. Ayaka bust-to-waist, left of center (~36–40% X). Status/local-only pill top left. Floating frosted chat drawer (400–440px) on the right.

**Phone (<768px):** `100dvh` + `visualViewport`. Ayaka chest-up in the upper ~42–48%, with a tap-to-peek toggle. Rounded, collapsible chat sheet in the lower ~52–58%. Composer pinned above the keyboard.

## States

1. **Asleep (on load):** 35% warm nightlight, closed eyes, slow breathing, faint `zZz`. The GPU is **not** started.
2. **Stirring:** starts when the user taps "Wake Ayaka" or sends a first message. The composer stays unlocked and queues that message.
3. **Awake:** once the model is ready, the lamp ramps to 100% (~1.2s), then a blink and a smile. Subtle breathing, blinking and clamped look-at run from here.
4. **Crisis mode:** see below.

## Expressions

Ease in ~0.2s, hold ~2–4s, short cooldown, then blink softly back to baseline.

| Emoticons | Expression |
|---|---|
| `^_^` `^.^` `:D` | happy |
| `T_T` `;_;` `Q_Q` | sad |
| `>_<` `>.<` | flustered, playful mix |
| `o_o` `O_O` | surprised |
| `-_-` `u_u` | sleepy/relaxed |
| `:/` | thoughtful/neutral |

## Crisis mode

- Stop particles, playful motion and emoticon triggers. No flashing red. Never lock the chat.
- Lamp to 65%, warm neutral `#EADCC9`.
- Calm, upright, attentive pose (`neutral` 0.85, `relaxed` 0.15).

## Performance and accessibility

- Avatar: ~15k–25k triangles, 1K textures, ~8–12 MB max
- VRoid export: Delete Transparent Meshes, lower hair smoothness/cross-section, fewer materials, minimal SpringBones
- `dpr` ≤ 1.5, no dynamic shadow maps, no bloom
- Pause the render loop on hidden tabs
- Low-power toggle and `prefers-reduced-motion` support

---

## Proposed changes (not agreed yet)

1. **Map the emoticons she actually uses.** Share of the 2,652 replies in the training dataset containing each: `^_^` 67%, `:3` 65%, `;)` 22%, `XD` 21%, `>_<` 14%, `:D` 7%, `T_T` 3%. `:3`, `;)` and `XD` have no expression above, while `^.^`, `Q_Q`, `o_o`, `u_u` and `:/` never appear.
   - `:3` → smug/cat smile (happy at ~0.5); `;)` → one-eye wink; `XD` → big laugh (happy 1.0, eyes closed); `uwu` → soft relaxed smile
   - `^_^` and `:3` are in most replies, so keep them subtle and let rarer emoticons win when a reply has several.
2. **Define what triggers crisis mode.** Suggested: check the user's message in the browser and again in FastAPI, before the reply. When unsure, switch to it. Stay in it for the rest of the chat.
3. **Hide emoticons from the text in crisis mode.** 54 of the 145 distress replies in the dataset contain one, so she will likely use them there too.
4. **Contrast fix.** If the lamp glow sits behind the chat panel, secondary text drops to 3.7:1 (4.5:1 is the usual minimum), so keep the lamp left of the drawer or make the panel more opaque.
5. **Tablet layout (768–1023px)** is not covered. Suggested: use the phone layout.
