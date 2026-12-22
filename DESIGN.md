# Ayaka site: design brief v3 (midnight)

This is the only design brief. It replaces every earlier version. The user wants: a dark midnight chill theme, real
liquid glass, an actual anime girl, smooth 3D motion on scroll, a custom cursor, and a clean simple layout.

## The idea

**It is midnight and Ayaka is up with you.** She stands large in a dark, quiet space, lit like a night scene in an anime
film. She is the brightest thing on the page. Scrolling moves the camera around her. Talking to her feels like a visual novel.

## Colour and light

| Use | Value |
|---|---|
| Background | `#07090F` at the edges to `#121A2C` behind her |
| Panel tint | `#0E1524` at 45-60% over the blurred scene |
| Text | `#EEF2F8`, quiet text `#9AA7BD` |
| Interactive elements, cursor, focus | `#FFFFFF` white. Coral `#FF7A6B` appears only in the city lights |
| Key light on her | soft warm white, `#FFE9DC` |
| Rim light on her hair and shoulders | teal, `#5FD6D0`, thin and clear |
| Fill | deep indigo, `#2B3566`, low |

- The site is dark in **every** state. Asleep: dimmer, but her skin stays softly warm and alive, never grey or blue. Awake: the warm key light fades up on her face.
  Calm: rim light softens, everything slows. There is no sunrise, no daytime sky and no light theme.
- Her skin must look warm and healthy, and her white top must read as white cloth, not grey.
- Background: a smooth dark gradient with a few large, soft, out-of-focus city lights far behind her. No visible banding.

## Liquid glass

Think of Apple's liquid glass or a thick clear lens, not a balloon.

- **No floating glass objects.** No circle, lens, ribbon, torus or any other shape in the background.
- Glass appears only in: the huge "Ayaka" letters, the display text (see Type), the chat panel, and the cursor.
- The letters are thick, clear, rounded liquid glass. The city lights bend and slide through them as they move,
  so the name comes alive with scroll and pointer. The name must stay easy to read.
- In beat 2 the letters drift apart softly and fade out of focus. In beat 3 they are gone, leaving only the lights and the panel.
- Clear in the middle, with bright thin edges, sharp highlights and slight colour splitting at the rim only.
  If it looks milky, white or inflatable, it is wrong.
- The letters never pass in front of her face or body, at any scroll position or screen size.
- The chat panel is the same material: dark, blurred, a thin bright top edge, refraction near the border.

## Scroll story (three beats, one continuous camera move)

1. **Meet her.** Mid-thigh up, centred. Her head and body fill at least 80% of the screen height. Huge "Ayaka" behind her.
2. **Come closer.** A real close-up: her face, from chin to top of hair, fills at least 55% of the screen height. Eyes and head follow the cursor.
3. **Talk.** She is waist-up on one side (above the panel on phones), and the glass panel condenses beside her.

Scrolling up reverses it smoothly. Returning visitors with a saved chat start at beat 3. Scrolling never starts the backend.

## Type

- Display font: **Reggae One** (`@fontsource/reggae-one`), an anime-title face chosen by the user, for the huge name, the
  scroll lines and "Talk to her". Quiet sans for chat text only.
- **Scroll lines** are large glass title text, not a caption in the corner. They sit behind her, split to either side of
  her head ("Still half" on the left, "asleep." on the right). On phones: one centred line above her head. Always readable.
- **"Talk to her"** is glass text laid over the front of her hoodie in beat 1, centred, below her chin and clear of her
  face and hands. It is a real link. Asleep, it glides to the close-up, where she can be woken. Awake, it glides to the chat.
- There is no top bar: no small "Ayaka" at top left, no link at top right.

## Waking her

- **Tapping her face or head is the only way to wake her.** There is no "Wake her" button.
- Beat 2 is where it happens. The line reads "Still half asleep." with a small quiet hint near her: "tap her to wake her".
- The first tap starts the backend at once. She reacts in that same moment: scrunches her eyes, sways her head, mumbles
  a short line. She keeps stirring until the backend is ready. More taps get small different reactions and never send
  another wake request. This makes the model's start-up time part of the scene.
- When ready she opens her eyes, looks at the user and smiles. About 1.5s later the view glides to the chat, unless the
  user has scrolled in the meantime.
- While asleep the chat panel shows only "She's asleep. Tap her to wake her." and any saved history. The input appears once she is awake.
- Awake, tapping her face gives a small playful reaction (blink, surprised look, soft pout). It never calls the backend. Calm mode turns this off.
- Over her face the cursor opens into its lens. A real button covers her head for keyboard and screen readers
  ("Wake Ayaka"), and it also works on the fallback figure without WebGL.

## Ayaka

- Avatar: `web/public/avatar/ayaka.vrm`, the user's own. Never replace or edit it. They will drop in newer versions, so
  framing must come from measured bones and bounding boxes, not fixed heights.
- Never a mannequin: weight on one leg, hips and shoulders tilted opposite ways, arms asymmetric (for example one hand
  held behind her or near her chest), head slightly tilted, breathing, small posture shifts, hair and skirt moving.
- Her happy face is a soft **closed-mouth** smile: VRM `relaxed` (VRoid "Fun") at about 0.6. Never use the `happy` preset (VRoid "Joy"): it
  drops her mouth open with half-shut eyes and looks creepy. `^_^` closes her eyes with the same closed smile for about a
  second, then settles to the soft smile with eyes open.
- Expressions follow emoticons as they already do in `web/src/lib/emoticons.ts`. A wink lasts about a second, then
  settles to a soft smile. It must not stay stuck.
- Mood: cool, composed, a bit teasing, cosy. The camera is respectful: face first, no lingering on her body.

## Chat as a visual novel

- Her reply is large readable text in the one glass panel, with her name. No bubbles, avatar icons or header bar.
- The input has no outline or box in any state. When focused, its thin underline turns from grey to white.
- The user's last message is small above it. Older ones open with a quiet "History" control. One line-style input.
- Stop, retry and clear exist but stay quiet. Long answers and code scroll inside the panel.

## Cursor

A small **white** dot that opens into a clear glass lens over clickable things (see Motion). The lens never blurs what is under it: text stays sharp, only slightly magnified or bent at the rim. Normal text caret over text.
Mouse and trackpad only; touch and reduced motion keep the normal cursor.

## Motion (taken from the user's own site, safecua.ateekshsood.dev)

Borrow how that site **moves**, not how it looks: no dot-matrix type, brackets, monospace labels or grid lines here.

- **One easing everywhere:** `cubic-bezier(.16, 1, .3, 1)`. Fast start, long soft landing. No bounces.
- **Scroll:** Lenis with `duration: 0.85`, `easing: t => 1 - (1 - t) ** 4`. Jumps ("Talk to her") take 1.4s.
- **Hold, then move:** each beat rests for the first 55% of its scroll range, then travels to the next in the last 45%
  with a smoothstep. The scene follows smoothed progress (`current += (target - current) * min(1, dt * 10)`), so it glides
  to a stop after the wheel does.
- **No opening animation or loader.** The scene fades in once, softly, over about 0.6s when the avatar is ready.
- **Text:** lines rise out of a mask from `translateY(110%)` in 1.2s, 0.06s apart. Other elements rise 24px and fade in over 1s.
  The beat 2 line brightens word by word with scroll.
- **City lights are the moving background:** the same soft lights rearrange with scroll. Beat 1: a scattered far skyline.
  Beat 2: they drift into a loose arc behind her head. Beat 3: they settle low behind her and the panel. They are few, large,
  blurred and dim, never a starfield. A click nudges them outward, and they ease back.
- **Pointer depth:** the background and glass letters shift slightly with the pointer, eased, by different amounts. She turns her
  eyes first, then her head.
- **Cursor:** spring `stiffness 500, damping 40`. A small dot that opens into a 64px clear lens over clickable things in 0.4s.
- **Links:** on hover the label rolls up and a copy rolls in from below, 0.7s.
- **Reduced motion:** none of the above, only short fades. **Calm mode:** slower, no click nudge.

## Never

Light theme, daytime sky, purple or neon gradients, glowing borders, starfields, sparkle icons, pills, badges, feature
cards, suggestion chips, sidebars, marketing copy, a helpline card, a second accent colour on controls.

## Limits

- Smooth on integrated laptop graphics (the user's: Intel Iris Xe, 1920x1080, 144 Hz), with no visible freeze after the page appears. At least 30 fps on a mid-range phone (phones may use blur instead of real refraction).
- `prefers-reduced-motion`: fades between beats, no camera travel. Text contrast at least 4.5:1.
- Works by keyboard. Chat works without WebGL. No footer, notes or credits on the page.
