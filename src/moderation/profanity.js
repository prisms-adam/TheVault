const words = require('./blocked-words.json');

// Join dictionary phrases just like input tokens, so "piece of shit" can match without banning "shit".
const english = new Set(words.english.map(word => word.replace(/\s+/g, '')));
const longestWord = Math.max(...Array.from(english, word => word.length));
const profanityError = {
  code: 'PROFANITY',
  error: 'Please remove inappropriate language before posting.',
};

function isBlank(text) {
  return !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(text);
}

// Only join whole tokens, so "f.u.c.k" matches but "class" and "Scunthorpe" do not.
// The dictionary caps the lookahead, even for messages made up of single letters.
function hasEnglishWord(text) {
  const tokens = text.match(/[a-z]+/g) || [];
  for (let start = 0; start < tokens.length; start++) {
    let candidate = '';
    for (let end = start; end < tokens.length; end++) {
      candidate += tokens[end];
      if (candidate.length > longestWord) break;
      if (english.has(candidate)) return true;
    }
  }
  return false;
}

function containsProfanity(text) {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  const compact = normalized.replace(/[\p{P}\p{S}\s]/gu, '');
  if (words.chinese.some((word) => compact.includes(word))) return true;
  if (hasEnglishWord(normalized)) return true;
  const substitutions = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', '@': 'a', '$': 's', '!': 'i' };
  const decoded = normalized.replace(/[01345@$]|!(?=[a-z])/g, (char) => substitutions[char]);
  return decoded !== normalized && hasEnglishWord(decoded);
}

module.exports = { containsProfanity, isBlank, profanityError };
