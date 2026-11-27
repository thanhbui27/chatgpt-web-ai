/** All ChatGPT-specific selectors live here. Fail closed if site markup changes. */
export const selectors = {
  prompt: '#prompt-textarea, textarea[data-testid="prompt-textarea"], #mobile-composer-prompt, textarea[aria-label="Chat with ChatGPT"]',
  send: 'button[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="Send message"]',
  stop: 'button[data-testid="stop-button"], button[aria-label="Stop streaming"], button[aria-label="Stop generating"]',
  assistant: '[data-message-author-role="assistant"]',
  user: '[data-message-author-role="user"]',
  content: '.markdown, [data-testid="message-content"]',
  account: '[data-testid="accounts-profile-button"], button[data-testid="profile-button"], button[aria-label="Open profile menu"], button[aria-label="Open user menu"]',
  login: '[data-testid="login-button"], a[href*="/auth/login"], button[data-testid="login-signup-button"]',
  completed: 'button[data-testid="copy-turn-action-button"], button[aria-label="Copy"], button[data-testid="good-response-turn-action-button"]',
  turn: '[data-testid^="conversation-turn-"], article',
  errors: '[role="alert"]',
} as const;
