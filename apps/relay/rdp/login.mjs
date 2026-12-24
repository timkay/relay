// A bare email does not identify which Windows account provider owns it.
// Try each spelling once, only after an explicit credential rejection. Explicit
// domains and ordinary local usernames are always sent exactly as supplied.
export class RdpLogin {
  constructor(username) {
    const email = typeof username === 'string' && /^[^\s@\\]+@[^\s@\\]+$/.test(username);
    this.accounts = email
      ? [
          {username:'MicrosoftAccount\\' + username, provider:'MicrosoftAccount'},
          {username:'AzureAD\\' + username, provider:'AzureAD'},
          {username, provider:'Email'},
        ]
      : [{username, provider:'Supplied account'}];
    this.index = 0;
    this.authenticated = false;
  }
  get account() { return this.accounts[this.index]; }
  advance(error) {
    if (this.authenticated || error.authenticationRejected !== true || this.index + 1 >= this.accounts.length) return false;
    this.index++;
    return true;
  }
}

// FreeRDP needs a fresh native context for each login. Always dispose of a
// rejected context before creating the next, and release the saved password
// when this bounded login sequence finishes.
export function connectRdpLogin(config, create, attempt, painted) {
  const login = new RdpLogin(config.username);
  try {
    for (;;) {
      attempt(login.account.provider);
      const connection = create();
      try {
        connection.connect({...config, username:login.account.username}, painted);
        return connection;
      } catch (error) {
        connection.close();
        if (!login.advance(error)) throw error;
      }
    }
  } finally {
    config.password = '';
  }
}
