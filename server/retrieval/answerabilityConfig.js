const MODES = ['legacy', 'shadow', 'enforce'];

export function resolveAnswerabilityMode(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 'shadow';
  }

  const mode = String(value).trim().toLowerCase();

  if (!MODES.includes(mode)) {
    throw new Error(`Unsupported ANSWERABILITY_MODE "${value}".`);
  }

  return mode;
}

export function isShadowMode(mode) {
  return mode === 'shadow';
}

export function isEnforceMode(mode) {
  return mode === 'enforce';
}
