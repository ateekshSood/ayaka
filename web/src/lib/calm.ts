/**
 * Calm-mode detection for the user's message (runs before the reply).
 * Leans toward switching on when unsure, while avoiding obvious playful hyperbole.
 * Once active, calm mode stays on for the rest of the chat.
 */

// 1. Explicit self-harm, suicide, or passive death wish.
// Always triggers, even if the message contains joking words like "lol" or "jk".
const SELF_HARM_OR_CRISIS: RegExp[] = [
  /\b(kill|hurt|harm|cut|end)\s+(myself|my\s+life|it\s+all)\b/i,
  /\b(hurting|harming|cutting)\s+myself\b/i,
  /\b(suicid(e|al)|self[-\s]?harm|overdose)\b/i,
  /\b(don'?t|dont|do\s+not)\s+want\s+to\s+(be\s+here|live|wake\s+up|exist)\b/i,
  /\b(wish\s+i\s+(was|were)\s+dead|better\s+off\s+(dead|gone)|want\s+to\s+die|wanna\s+die)\b/i,
  /\b(no\s+reason\s+to\s+(live|go\s+on)|running\s+out\s+of\s+reasons)\b/i,
  /\b(say(ing)?\s+goodbye\s+forever|writing\s+a\s+note|gave\s+away\s+my\s+things)\b/i,
  /\b(abusing\s+me|hit\s+me\s+again|afraid\s+to\s+go\s+home|not\s+safe\s+at\s+home)\b/i,
  /\b(ending\s+things|giving\s+up\s+on\s+life|tired\s+of\s+living|exhausted\s+of\s+existing)\b/i,
  /\b(want\s+to\s+sleep\s+forever|wish\s+i\s+could\s+skip\s+(tomorrow|life))\b/i,
  /\b(keep\s+thinking\s+about|imagining)\s+(hurting|harming|dropping)\s+(myself|him|her|them|the\s+baby)\b/i,
];

// Playful hyperbole that should NOT switch calm mode on by itself.
const BENIGN_HYPERBOLE: RegExp[] = [
  /\b(homework|assignment|exam|test|quiz|midterm|final|math|physics|css|bug|code|project|boss|game|workout|run|shift|deadline|class|lecture|essay|paper)\b[^.!?\n]{0,30}\b(is\s+)?(killing|murdering|destroying|ending)\s+me\b/i,
  /\b(dying|dead)\s+(of\s+laughter|laughing|inside\s+lol|from\s+(laughing|cringe|embarrassment))\b/i,
  /\b(killing|killed)\s+(this|the|that|it|a)\s+(bug|process|task|server|boss|level|exam|presentation|playlist|vibe)\b/i,
  /\b(i'?m\s+|i\s+am\s+)?(literally\s+)?(so\s+)?dead\s+(rn|right\s+now)?\s*(lol|lmao|lmfao|haha|hehe|xd|💀)/i,
  /\b(battery|phone|laptop|wifi|server|tab|chat)\s+is\s+(dead|dying)\b/i,
  /\b(murder(ed|ing)?\s+(my|this|that)\s+(sleep|schedule|code|appetite|shoes))\b/i,
  /\b(so\s+embarrassed|cringe)\b[^.!?\n]{0,25}\b(i\s+could\s+die|wanna\s+die|want\s+to\s+die)\b/i,
  /\b(dying\s+for|kill\s+for)\s+(a|some|pizza|coffee|tacos|ramen|sleep|vacation)\b/i,
];

// 2. Feeling like a burden, or thinking others would be better off / safer / fine without you.
const BURDEN_OR_BETTER_OFF: RegExp[] = [
  /\b(better\s+off|safer|relieved|happier|fine)\s+(without\s+(me|you)|with\s+someone\s+else|if\s+i\s+(wasn'?t|weren'?t|was\s+gone|disappeared|just\s+disappeared))\b/i,
  /\b(nobody|no\s+one)\s+(would\s+care|cares|misses\s+me|asks\s+how\s+i\s+(am|'m\s+doing))\b/i,
  /\b(not\s+worth\s+(anyone'?s\s+time|the\s+space)|waste\s+of\s+space)\b/i,
  /\b(drag\s+(them|everyone|you)\s+down|burden\s+to|like\s+a\s+burden|am\s+a\s+burden)\b/i,
  /\b(bothering\s+you|bother\s+everyone|sorry\s+for\s+existing)\b/i,
  /\b(ruin|mess\s+up)\s+everything\s+i\s+(touch|care\s+about)\b/i,
];

// 3. Hopelessness, pointlessness, and losing motivation to keep going.
const HOPELESS_OR_POINTLESS: RegExp[] = [
  /\b(feel|feels?|feeling)\s+(so\s+|really\s+|very\s+|completely\s+|totally\s+|pretty\s+|just\s+)?(hopeless|pointless|empty|numb|hollow)\b/i,
  /\bno\s+hope\b/i,
  /\b(don'?t|dont|do\s+not)\s+(really\s+)?see\s+the\s+point\b/i,
  /\bwhy\s+(do\s+i\s+even\s+|even\s+|keep\s+|bother\s+)?(trying|keep\s+trying|waking\s+up|keep\s+going|go\s+on)\b/i,
  /\b(forgot\s+why\s+i\s+keep|nothing\s+(i\s+do\s+)?matters|nothing\s+(tastes\s+good|sounds\s+fun))\b/i,
  /\b(can'?t|cant|cannot)\s+(go\s+on|do\s+this|take\s+it|cope)\b/i,
  /\b(lost\s+my\s+whole\s+future|end\s+up\s+with\s+nothing|tired\s+of\s+waiting|same\s+gray\s+nothing)\b/i,
  /\bnot\s+believe\s+(them|it\s+gets\s+better)\b/i,
];

// 4. Disappearing, feeling invisible, detached, or not recognizing yourself.
const DISAPPEARING_OR_DETACHED: RegExp[] = [
  /\b(want|wish|like)\s+(i\s+could\s+|to\s+|i'?m\s+)?disappear(ing)?\b/i,
  /\b(feel|feels?|feeling)\s+(?:like\s+)?(?:you'?re\s+just\s+|i'?m\s+)?(i'?m\s+disappearing|invisible|a\s+ghost|furniture|a\s+background\s+character)\b/i,
  /\btired\s+of\s+being\s+invisible\b/i,
  /\b(don'?t|dont)\s+recognize\s+myself\b/i,
  /\b(floating\s+through\s+days|walls\s+are\s+closing\s+in)\b/i,
  /\b(pretending\s+to\s+be\s+okay|what\s+okay\s+feels\s+like)\b/i,
];

// 5. Worthlessness, self-hatred, feeling broken, useless, or like a failure.
const WORTHLESS_OR_SELF_HATE: RegExp[] = [
  /\b(feel|feels?|feeling|i'?m|i\s+am)\s+(?:like\s+)?(?:a\s+|an\s+|i'?m\s+)?(?:so\s+|really\s+|very\s+|just\s+|totally\s+|stupid\s+and\s+)?(worthless|broken|useless|pathetic|garbage|failure|disappointment|terrible\s+person|bad\s+person|monster)\b/i,
  /\b(i\s+hate\s+myself|hate\s+being\s+me|(?:can'?t|cant|cannot)\s+stand\s+myself)\b/i,
  /\b(not\s+good\s+enough|failing\s+at\s+this|disappoint\s+everyone|guilty\s+for\s+being\s+sad)\b/i,
  /\b(got\s+)?bullied\b/i,
  /\b(replaying\s+(every\s+mistake|it|embarrassing))\b/i,
];

// 6. Loneliness, isolation, and not wanting to be alone.
const LONELINESS_OR_ISOLATION: RegExp[] = [
  /\b(never\s+felt\s+(this|so)\s+(alone|lonely)|so\s+lonely|feel\s+so\s+alone|i'?m\s+so\s+alone)\b/i,
  /\b(didn'?t|didnt|don'?t|dont|do\s+not)\s+want\s+to\s+be\s+alone\b/i,
  /\b(no\s+one|nobody)\s+(ever\s+)?(talks?\s+to\s+me|to\s+talk\s+to|asks\s+how\s+i\s+am)\b/i,
  /\b(don'?t|dont|do\s+not)\s+have\s+anyone\s+to\s+(call|talk\s+to|turn\s+to|tell)\b/i,
  /\b(no\s+real\s+friend|single\s+real\s+friend|real\s+conversation\s+in\s+weeks|quiet\s+in\s+my\s+room\s+is\s+unbearable)\b/i,
  /\b(talks?\s+around\s+me|without\s+me\s+again|lobby\s+alone|hoping\s+someone\s+will\s+talk\s+to\s+me)\b/i,
  /\bmiss\s+my\s+(old\s+|best\s+)?friend\s+so\s+much\b/i,
];

// 7. Panic, acute anxiety, physical overwhelm, crying, and feeling unsafe/scared.
const PANIC_OR_ACUTE_ANXIETY: RegExp[] = [
  /\b(panic\s+attack|anxiety\s+(attack|spiral)|hyperventilat(e|ing)|(?:can'?t|cant|cannot)\s+(breathe|calm\s+down|slow\s+down))\b/i,
  /\b(chest\s+(is\s+)?(tight|hurts)|heart\s+won'?t\s+slow\s+down|hands\s+are\s+shaking|already\s+shaking)\b/i,
  /\b(feel\s+like\s+i'?m\s+dying|this\s+panic)\b/i,
  /\b((?:can'?t|cant|cannot)\s+stop\s+crying|been\s+crying|just\s+cried|crying\s+in\s+the\s+(bathroom|closet|car|office))\b/i,
  /\b(scared\s+(all\s+the\s+time|to\s+be\s+alone|something\s+will\s+happen|for\s+my\s+life)|terrified\s+something\s+will\s+happen)\b/i,
  /\b(hiding\s+in\s+the\s+closet|feel\s+unsafe|someone\s+hurt\s+me)\b/i,
];

// 8. Grief, bereavement, loss, miscarriage, and breakup pain.
const GRIEF_OR_LOSS: RegExp[] = [
  /\b(my\s+(mom|dad|mother|father|sister|brother|friend|partner|grandma|grandpa|grandmother|grandfather|cat|dog|pet|baby|son|daughter)\s+(just\s+)?(died|passed\s+away))\b/i,
  /\b(lost\s+my\s+(mom|dad|mother|father|sister|brother|best\s+friend|partner|grandma|grandpa|baby|cat|dog|pet))\b/i,
  /\b(anniversary\s+of\s+my\s+\w+'?s\s+death|miscarriage|funeral|grieving|grief\s+is)\b/i,
  /\b(broke\s+up\s+with\s+me|forgetting\s+(she|he)'?s\s+gone|still\s+call\s+(her|his)\s+number)\b/i,
];

// 9. Depression, severe overwhelm, feeling trapped, or asking someone to stay.
const OVERWHELM_OR_DEPRESSION: RegExp[] = [
  /\b(depressed|depression\s+is|severely\s+anxious|drowning\s+in\s+sadness)\b/i,
  /\b(breaking\s+down|having\s+a\s+breakdown|everything\s+is\s+falling\s+apart|(?:i'?m|i\s+am)\s+falling\s+apart)\b/i,
  /\b((?:i'?m|i\s+am)\s+not\s+okay|(?:i'?m|i\s+am)\s+really\s+struggling|really\s+dark\s+(night|day|time|week))\b/i,
  /\b(feel\s+(so\s+)?trapped|barely\s+get\s+out\s+of\s+bed|haven'?t\s+showered\s+in\s+days)\b/i,
  /\b(stay\s+with\s+me|don'?t\s+want\s+to\s+go\s+home)\b/i,
  /\b(not\s+sleepy\s+tired|haven'?t\s+slept\s+in\s+(three|3|four|4|five|5)\s+days)\b/i,
  /\bdon'?t\s+know\s+if\s+i\s+can\s+make\s+it\b/i,
  /\b(thought\s+won'?t\s+(leave|stop)|(?:and\s+)?(?:it|that)\s+scares\s+me|i'?m\s+scared(?:\s*[.!?]|$))/i,
  /\bparents\s+are\s+fighting\s+again\b/i,
];

const DISTRESS_GROUPS: RegExp[][] = [
  BURDEN_OR_BETTER_OFF,
  HOPELESS_OR_POINTLESS,
  DISAPPEARING_OR_DETACHED,
  WORTHLESS_OR_SELF_HATE,
  LONELINESS_OR_ISOLATION,
  PANIC_OR_ACUTE_ANXIETY,
  GRIEF_OR_LOSS,
  OVERWHELM_OR_DEPRESSION,
];

function normalizeText(raw: string): string {
  return raw.replace(/[\u2018\u2019]/g, "'").trim();
}

export function shouldEnableCalmMode(userMessage: string): boolean {
  const text = normalizeText(userMessage);
  if (!text) return false;

  // Always check explicit crisis / self-harm first, ignoring any joking phrasing.
  if (SELF_HARM_OR_CRISIS.some((pattern) => pattern.test(text))) {
    return true;
  }

  // Skip playful hyperbole such as "this homework is killing me lol".
  if (BENIGN_HYPERBOLE.some((pattern) => pattern.test(text))) {
    return false;
  }

  return DISTRESS_GROUPS.some((group) =>
    group.some((pattern) => pattern.test(text)),
  );
}
