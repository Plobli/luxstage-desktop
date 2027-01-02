const test = require('node:test')
const assert = require('node:assert')
const { isSafeExternal } = require('../src/external-link')

test('Webadressen dürfen nach draußen', () => {
  for (const url of ['https://docs.luxstage.app', 'http://example.com/a?b=c', 'HTTPS://example.com']) {
    assert.equal(isSafeExternal(url), true, url)
  }
})

test('andere Protokolle und Unsinn nicht', () => {
  for (const url of ['mailto:info@example.com', 'file:///Applications/Calculator.app', 'smb://host/share', 'javascript:alert(1)', 'ms-msdt:/id', 'x-apple.systempreferences:', 'data:text/html,x', '/etc/passwd', '', undefined]) {
    assert.equal(isSafeExternal(url), false, String(url))
  }
})
