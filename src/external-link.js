// Links aus der Seite dürfen nur als Webadresse nach draußen. Andere Protokolle (file:, smb:, App-Links)
// könnten Programme starten oder Dateien öffnen.
const ALLOWED = new Set(['http:', 'https:'])

function isSafeExternal(url) {
  try {
    return ALLOWED.has(new URL(url).protocol)
  } catch {
    return false
  }
}

module.exports = { isSafeExternal }
