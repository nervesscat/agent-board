import { describe, expect, it } from 'vitest'

import {
  buildReport,
  checkReport,
  groupKey,
  LOG_LINES,
  MAX_BODY_BYTES,
  scrubLines,
  scrubText,
} from './app/reports.mjs'

describe('scrubText: each rule', () => {
  it('removes a bearer token', () => {
    expect(scrubText('sent Bearer abc.DEF_123~x+y/z=')).toBe('sent Bearer [removed]')
  })

  it('removes an Authorization header line', () => {
    expect(scrubText('Authorization: Basic dXNlcjpwYXNz\nnext')).toBe('Authorization: [removed]\nnext')
  })

  it('removes Cookie and Set-Cookie lines', () => {
    expect(scrubText('Cookie: session=abc\nSet-Cookie: x=1; HttpOnly\nok')).toBe(
      'Cookie: [removed]\nSet-Cookie: [removed]\nok',
    )
  })

  it('replaces an email address', () => {
    expect(scrubText('contact jane.doe+tag@example.org now')).toBe('contact [email] now')
  })

  it('replaces a home folder with ~ on Linux, macOS and Windows', () => {
    expect(scrubText('at /home/alice/app/x.mjs:1:2')).toBe('at ~/app/x.mjs:1:2')
    expect(scrubText('at /Users/bob/Library/a.js')).toBe('at ~/Library/a.js')
    expect(scrubText('at C:\\Users\\carol\\AppData\\b.mjs')).toBe('at ~\\AppData\\b.mjs')
  })

  it('replaces a long secret-looking string', () => {
    expect(scrubText('key 9f8e7d6c5b4a39281706f5e4d3c2b1a0 end')).toBe('key [secret] end')
    expect(scrubText('id aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z done')).toBe('id [secret] done')
  })

  it('keeps ordinary words, short ids and paths that are not homes', () => {
    const text = 'Error at /opt/app/server.mjs:10:4 in renderPage (version 0.2.12)'
    expect(scrubText(text)).toBe(text)
  })

  it('removes the value of a secret-named setting', () => {
    expect(scrubText('REPORTS_TOKEN=hunter2 and password: hunter3')).toBe(
      'REPORTS_TOKEN=[removed] and password=[removed]',
    )
  })

  it('removes the value of a compound secret name (accessToken, clientSecret, githubApiKey)', () => {
    expect(scrubText('accessToken=abc123')).toBe('accessToken=[removed]')
    expect(scrubText('{"sessionSecret":"hunter2"}')).not.toContain('hunter2')
    expect(scrubText('clientSecret: s3cr3t')).toBe('clientSecret=[removed]')
    expect(scrubText('githubApiKey=abc123')).toBe('githubApiKey=[removed]')
  })

  it('removes a credential given as a command-line flag (--token x)', () => {
    expect(scrubText('run --token abc123def now')).toBe('run --token [removed] now')
  })

  it('removes a Basic credential and the value of a JSON authorization or cookie key, mid-line', () => {
    expect(scrubText('{"authorization":"Basic dXNlcjpwYXNzd29yZA=="}')).not.toContain('dXNlcjpwYXNz')
    expect(scrubText('{"cookie":"reports_session=abcdef; other=1"}')).not.toContain('abcdef')
    expect(scrubText('sent with Basic dXNlcjpwYXNzd29yZA== to x')).not.toContain('dXNlcjpwYXNz')
  })

  it('scrubs a long run of letters or of newlines in well under a second', () => {
    for (const text of ['a'.repeat(60_000), '\n'.repeat(32_000) + 'x', ' '.repeat(60_000) + 'basic']) {
      const started = performance.now()
      scrubText(text)
      expect(performance.now() - started).toBeLessThan(500)
    }
  })
})

describe('scrubLines: ticket text never leaves', () => {
  it('blanks the values of title, body and text keys in a logged JSON line', () => {
    const lines = scrubLines(['{"title":"Pay the rent","body":"line\\"x\\"","status":"todo"}'])
    expect(lines).toEqual(['{"title":"[removed]","body":"[removed]","status":"todo"}'])
  })

  it('blanks the title and body of a JSON text that is logged inside a JSON line (R8)', () => {
    const line = '{"level":"error","msg":"{\\"title\\":\\"Secret ticket text\\",\\"body\\":\\"private\\"}"}'
    expect(scrubLines([line])).toEqual([
      '{"level":"error","msg":"{\\"title\\":\\"[removed]\\",\\"body\\":\\"[removed]\\"}"}',
    ])
  })

  it('blanks a whole title that holds an escaped quote inside a JSON text logged in a JSON line (R1)', () => {
    const quoted =
      '{"level":"error","msg":"{\\"title\\":\\"Say \\\\\\"hi\\\\\\" there\\",\\"body\\":\\"private\\"}"}'
    expect(scrubLines([quoted])).toEqual([
      '{"level":"error","msg":"{\\"title\\":\\"[removed]\\",\\"body\\":\\"[removed]\\"}"}',
    ])
    const backslash =
      '{"level":"error","msg":"{\\"title\\":\\"C:\\\\\\\\dir \\\\\\"x\\\\\\"\\",\\"body\\":\\"b\\"}"}'
    expect(scrubLines([backslash])).toEqual([
      '{"level":"error","msg":"{\\"title\\":\\"[removed]\\",\\"body\\":\\"[removed]\\"}"}',
    ])
    const body = '{"level":"error","msg":"{\\"body\\":\\"a \\\\\\"b\\\\\\" c\\",\\"status\\":\\"todo\\"}"}'
    expect(scrubLines([body])).toEqual([
      '{"level":"error","msg":"{\\"body\\":\\"[removed]\\",\\"status\\":\\"todo\\"}"}',
    ])
  })

  it('keeps a JSON text logged in a JSON line that has no title or body', () => {
    const line = '{"level":"info","msg":"{\\"count\\":3,\\"status\\":\\"say \\\\\\"hi\\\\\\"\\"}"}'
    expect(scrubLines([line])).toEqual([line])
  })

  it('caps the count of lines at LOG_LINES and the length of each', () => {
    const many = Array.from({ length: LOG_LINES + 5 }, (_, i) => `line ${i}`)
    expect(scrubLines(many)).toHaveLength(LOG_LINES)
    expect(scrubLines(['x'.repeat(2000)])[0].length).toBeLessThanOrEqual(500)
  })
})

const base = {
  kind: 'crash',
  message: 'Cannot find module "/home/alice/x.mjs"',
  stack: 'Error: boom\n    at load (/home/alice/x.mjs:3:9)\n    at main (/home/alice/y.mjs:1:1)',
  logLines: ['started with Bearer abc123def456ghi789'],
  version: '0.2.12',
  os: 'linux 6.8.0',
  glibc: '2.31',
  mode: 'local',
  installId: '0123456789abcdef0123456789abcdef',
  createdAt: '2026-12-13T10:00:00.000Z',
}

describe('buildReport', () => {
  it('scrubs every free text field and keeps the rest', () => {
    const report = /** @type {any} */ (
      buildReport({ ...base, kind: 'bug', title: 'Pay rent for jane@example.org' })
    )
    expect(report.message).toBe('Cannot find module "~/x.mjs"')
    expect(report.stack).toContain('at load (~/x.mjs:3:9)')
    expect(report.logLines).toEqual(['started with Bearer [removed]'])
    expect(report.title).toBe('Pay rent for [email]')
    expect(report).toMatchObject({ kind: 'bug', version: '0.2.12', glibc: '2.31', mode: 'local' })
  })

  it('drops a title for a crash, which is not the person text', () => {
    expect(/** @type {any} */ (buildReport({ ...base, title: 'secret plan' })).title).toBeUndefined()
  })
})

describe('checkReport', () => {
  it('accepts a built report', () => {
    const r = checkReport(buildReport(base))
    expect(r.ok).toBe(true)
  })

  it('refuses a bad shape with a 400 reason', () => {
    expect(checkReport({ ...buildReport(base), kind: 'other' })).toMatchObject({ ok: false, status: 400 })
    expect(checkReport({ ...buildReport(base), installId: 'nothex' })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(checkReport({ ...buildReport(base), createdAt: 'yesterday' })).toMatchObject({ ok: false })
    expect(checkReport('not an object')).toMatchObject({ ok: false, status: 400 })
  })

  it('refuses a report that is within 64 KB as built, but over it with the reportId the queue adds', () => {
    const quoted = Array.from({ length: LOG_LINES }, () => `${'"'.repeat(52)}${'x'.repeat(448)}`)
    const sized = (/** @type {string} */ stack) =>
      buildReport({ ...base, message: 'm'.repeat(1990), logLines: quoted, stack })
    const size = (/** @type {unknown} */ r) => Buffer.byteLength(JSON.stringify(r))
    const empty = sized('')
    const near = sized('x'.repeat(MAX_BODY_BYTES - 20 - size(empty)))
    expect(size(near)).toBe(MAX_BODY_BYTES - 20)
    expect(size({ ...near, reportId: 'a'.repeat(32) })).toBeGreaterThan(MAX_BODY_BYTES)
    expect(checkReport(near)).toMatchObject({ ok: false, status: 413 })
  })

  it('refuses a body over 64 KB with a 413', () => {
    const big = { ...buildReport(base), stack: 'x'.repeat(MAX_BODY_BYTES) }
    expect(checkReport(big)).toMatchObject({ ok: false, status: 413 })
  })
})

describe('scrubText: credentials in a web or database address (R4)', () => {
  it('removes the user name and the password of an address, and keeps its host and path', () => {
    expect(scrubText('env: DATABASE_URL=postgres://u:p@h/db')).toBe(
      'env: DATABASE_URL=postgres://[removed]@h/db',
    )
    expect(scrubText('GET https://alice:hunter2@git.example.com/repo/x')).toBe(
      'GET https://[removed]@git.example.com/repo/x',
    )
    expect(scrubText('clone ssh://git@example.com:22/repo.git')).toBe(
      'clone ssh://[removed]@example.com:22/repo.git',
    )
  })

  it('keeps an address that has no user name in it, and an at sign after its path', () => {
    const text = 'at http://localhost:47100/api/tickets?x=a@b and https://example.com/a/b@c'
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubText: a long base64 secret with a slash or a plus (R5)', () => {
  it('removes an AWS-style secret access key, which has slashes in it', () => {
    expect(scrubText('AWS wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY end')).toBe('AWS [secret] end')
  })

  it('removes an AWS-style key that ends a sentence, and keeps a run that ends in a dotted name', () => {
    expect(scrubText('AWS wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY.')).toBe('AWS [secret].')
    const path = 'at /opt/Ab3+Cd5+Ef7+Gh9+Ij1+Kl2+Mn4+Op6+Qr8+St0+Uv2+Wx3+Yz5/index.ts'
    expect(scrubText(path)).toBe(path)
  })

  it('removes a base64 run with a plus and a trailing equals sign', () => {
    expect(scrubText('blob Ab3+Cd5Ef7Gh9Ij1Kl2Mn4Op6Qr8St0Uv2Wx3Yz5Ab7Cd9Ef== end')).toBe('blob [secret] end')
  })

  it('keeps an ordinary absolute path in a stack frame, with pluses, at signs and dotted file names', () => {
    const frame =
      '    at load (/opt/build/cache/node_modules/.pnpm/@scope+pkg@1.2.3/node_modules/@scope/pkg/dist/chunk-ab12.js:4:2)'
    expect(scrubText(frame)).toBe(frame)
  })

  it('keeps a relative path to a dotted file that has a plus in a segment', () => {
    const text = 'Cannot read src/app+lib/index.ts'
    expect(scrubText(text)).toBe(text)
  })
})

describe('groupKey', () => {
  it('is the same for the same crash with other numbers, paths and user names', () => {
    const a = buildReport(base)
    const b = buildReport({
      ...base,
      message: 'Cannot find module "/home/bob/z.mjs"',
      stack: 'Error: boom\n    at load (/home/bob/q.mjs:99:1)',
    })
    expect(groupKey(a)).toBe(groupKey(b))
  })

  it('differs when the first line of the message differs', () => {
    expect(groupKey(buildReport(base))).not.toBe(groupKey(buildReport({ ...base, message: 'Other' })))
  })
})

describe('scrubText: Windows home folders and quoted secrets', () => {
  it('removes a user name from a Windows home folder, JSON-escaped, in lower case, or with forward slashes', () => {
    expect(scrubText('at open (C:\\\\Users\\\\alice\\\\AppData\\\\x.js:1:2)')).not.toContain('alice')
    expect(scrubText('at open (c:\\users\\alice\\AppData\\x.js:1:2)')).not.toContain('alice')
    expect(scrubText('at open (C:/Users/alice/AppData/x.js:1:2)')).not.toContain('alice')
    expect(scrubText('at open (C:\\Users\\alice\\AppData\\x.js:1:2)')).toBe('at open (~\\AppData\\x.js:1:2)')
  })

  it('removes a quoted secret value with spaces after a secret name or a flag', () => {
    expect(scrubText('node run --password "correct horse battery" now')).not.toContain('horse')
    expect(scrubText('config password="my secret pass" end')).not.toContain('secret pass')
    expect(scrubText('{"apiKey":"abc123 def456"}')).not.toContain('def456')
    expect(scrubText("config token='a b c' end")).not.toMatch(/\bb\b/)
  })
})

describe('scrubText: a whole quoted secret, escaped quotes, and home folders with a space', () => {
  it('removes a quoted secret with spaces under a name ending in KEY, every word of it', () => {
    expect(scrubText('SECRET_KEY="abc def ghi" next')).toBe('SECRET_KEY="[removed]" next')
    expect(scrubText("DJANGO_SECRET_KEY='abc def ghi' next")).toBe("DJANGO_SECRET_KEY='[removed]' next")
    expect(scrubText('PRIVATE_KEY="abc def ghi" next')).toBe('PRIVATE_KEY="[removed]" next')
    expect(scrubText('{"clientSecretKey":"abc def ghi"}')).not.toMatch(/def|ghi/)
  })

  it('removes a quoted secret that holds an escaped quote, to its closing quote', () => {
    expect(scrubText('{"password":"ab \\"cd ef\\" gh"}')).toBe('{"password":"[removed]"}')
    expect(scrubText('node run --password "ab \\"cd ef\\" gh" end')).toBe(
      'node run --password "[removed]" end',
    )
    expect(scrubText("config password='ab \\'cd ef\\' gh' end")).toBe("config password='[removed]' end")
  })

  it('removes the user name of a Windows or POSIX home folder that has a space in it', () => {
    expect(scrubText('at Object.open (C:\\Users\\John Smith\\AppData\\x.js:1:2)')).toBe(
      'at Object.open (~\\AppData\\x.js:1:2)',
    )
    expect(scrubText('at /home/John Smith/app/x.js:1:2')).toBe('at ~/app/x.js:1:2')
    expect(scrubText('at /Users/John Smith/Library/a.js')).toBe('at ~/Library/a.js')
  })
})

describe('scrubText: an unclosed quote runs to the end of its line, and a home folder ends at its name', () => {
  it('removes a secret value whose quote is never closed, to the end of its line', () => {
    expect(scrubText('run --token "abc def ghi')).toBe('run --token "[removed]"')
    expect(scrubText("run --token 'abc def ghi")).toBe("run --token '[removed]'")
    expect(scrubText('config password="abc def ghi')).toBe('config password="[removed]"')
    expect(scrubText('SECRET_KEY="abc def ghi')).toBe('SECRET_KEY=[removed]')
    expect(scrubText('{"password":"ab \\"cd ef')).not.toMatch(/cd|ef/)
  })

  it('removes a text field of a logged JSON line whose quote is never closed', () => {
    expect(scrubLines(['{"body":"the ticket words'])).toEqual(['{"body":"[removed]"'])
  })

  it('removes a home folder whose name ends the path, and the words after it on the same line', () => {
    expect(scrubText('Cannot read /home/alice. Please check permissions.')).toBe('Cannot read ~')
    expect(scrubText('Cannot open /home/alice when reading config, retry later')).toBe('Cannot open ~')
    expect(scrubText('Cannot read C:\\Users\\bob failed to read the file')).toBe('Cannot read ~')
  })

  it('keeps the words between two paths that are followed by a separator', () => {
    expect(scrubText('open /home/alice/a and /home/bob/b now')).toBe('open ~/a and ~/b now')
  })

  it('still removes a user name with a space when a path separator follows it', () => {
    expect(scrubText('at /home/John Smith/app/x.js:1:2')).toBe('at ~/app/x.js:1:2')
    expect(scrubText('at /Users/John Smith/Library/a.js')).toBe('at ~/Library/a.js')
  })
})

describe('scrubText: the real home folder and user name of the machine, with their spaces', () => {
  const home = { dir: '/home/John Smith', user: 'John Smith' }

  it('replaces the exact home folder with a space in it, wherever it ends', () => {
    expect(scrubText('Cannot read /home/John Smith.', home)).toBe('Cannot read ~.')
    expect(scrubText("ENOENT: no such file, open '/home/John Smith'", home)).toBe(
      "ENOENT: no such file, open '~'",
    )
    expect(scrubText('cwd is /home/John Smith', home)).toBe('cwd is ~')
    expect(scrubText('at /home/John Smith/app/x.js:1:2', home)).toBe('at ~/app/x.js:1:2')
  })

  it('does not cut the home folder short when a longer name continues it', () => {
    expect(scrubText('read /home/John Smithers/x', home)).toBe('read ~/x')
  })

  it('replaces a Windows home folder with a space and a backslash, escaped or with forward slashes', () => {
    const win = { dir: 'C:\\Users\\John Smith', user: 'John Smith' }
    expect(scrubText('Cannot read C:\\Users\\John Smith', win)).toBe('Cannot read ~')
    expect(scrubText('at open (C:\\\\Users\\\\John Smith\\\\AppData\\\\x.js:1:2)', win)).toBe(
      'at open (~\\\\AppData\\\\x.js:1:2)',
    )
    expect(scrubText('at open (c:/users/john smith/AppData/x.js)', win)).toBe('at open (~/AppData/x.js)')
  })

  it('keeps the words between two paths, and the words after a path that is not the home', () => {
    expect(scrubText('open /home/John Smith and /home/John Smith/b.txt then retry', home)).toBe(
      'open ~ and ~/b.txt then retry',
    )
    expect(scrubText('open /home/John Smith. then /home/alice/x and retry', home)).toBe(
      'open ~. then ~/x and retry',
    )
  })

  it('removes the OS user name right after a home prefix, and keeps it in ordinary paths and words', () => {
    expect(scrubText('at /home/jsmith/x.js', { dir: '/home/x', user: 'jsmith' })).toBe('at ~/x.js')
    expect(scrubText('at C:\\Users\\John Smith\\x.js', home)).toBe('at ~\\x.js')
    // Not a home folder: the segment keeps its words and its name.
    expect(scrubText('cache at /var/cache/jsmith/x', { dir: '/home/x', user: 'jsmith' })).toBe(
      'cache at /var/cache/jsmith/x',
    )
    expect(scrubText('/mnt/John Smith/x', home)).toBe('/mnt/John Smith/x')
    expect(scrubText('John Smith wrote the ticket', home)).toBe('John Smith wrote the ticket')
  })
})

describe('scrubText: the OS user name only where it is a home folder (R1)', () => {
  it('keeps ordinary paths and words whose segment equals the user name', () => {
    expect(scrubText('the test/dev page broke', { dir: '/home/x', user: 'dev' })).toBe(
      'the test/dev page broke',
    )
    expect(scrubText('Yes/no, I can reproduce it', { dir: '/home/x', user: 'no' })).toBe(
      'Yes/no, I can reproduce it',
    )
    expect(scrubText('at start (/app/server.js:10:3)', { dir: '/home/x', user: 'app' })).toBe(
      'at start (/app/server.js:10:3)',
    )
    expect(scrubText('cache at /var/cache/jsmith/x', { dir: '/home/x', user: 'jsmith' })).toBe(
      'cache at /var/cache/jsmith/x',
    )
  })
})

describe("scrubText: another account's home folder with a space leaves no word of its name (R2, R6)", () => {
  const machine = { dir: '/home/John', user: 'John' }

  it('removes the whole name of a folder that begins with the machine user name', () => {
    expect(scrubText('read /home/John Smith/x.js', machine)).toBe('read ~/x.js')
    expect(scrubText('open C:\\Users\\John Smith\\a', { dir: 'C:\\Users\\John', user: 'John' })).toBe(
      'open ~\\a',
    )
  })

  it('removes a folder with a space in its name that ends the text or is followed by a word', () => {
    expect(scrubText('cannot open /home/Mary Jo Smith', machine)).toBe('cannot open ~')
    expect(scrubText("ENOENT: open '/home/Mary Jo Smith'", machine)).not.toMatch(/Jo|Smith/)
    expect(scrubText('cwd /home/John Smith', machine)).toBe('cwd ~')
    expect(scrubText('cannot open C:\\Users\\John Smith', machine)).not.toMatch(/Smith/)
  })

  it('removes the machine home without a space, and keeps the punctuation after it', () => {
    expect(scrubText('Cannot read /home/John.', machine)).toBe('Cannot read ~.')
  })

  it("removes another account's name that continues after a dot, whole (R6)", () => {
    expect(scrubText('read /home/John.Smith/x', machine)).toBe('read ~/x')
    expect(scrubText('read /home/John.-x/y', machine)).toBe('read ~/y')
    expect(scrubText('read /home/John.jones', machine)).toBe('read ~')
  })

  it("removes another account's name that continues after a dot with a non-ASCII letter, whole (R2)", () => {
    expect(scrubText('read /home/John.Ömer/x', machine)).toBe('read ~/x')
    expect(scrubText('read /home/John.Жан/a', machine)).toBe('read ~/a')
    expect(scrubText('read /home/John.田中/a', machine)).toBe('read ~/a')
    expect(scrubText('read /home/John.é/a', machine)).toBe('read ~/a')
    expect(scrubText('open C:\\Users\\John.é\\a', { dir: 'C:\\Users\\John', user: 'John' })).toBe('open ~\\a')
  })

  it("removes another account's name that continues after two or more dots, whole (R1)", () => {
    expect(scrubText('read /home/John..Smith/x', machine)).toBe('read ~/x')
    expect(scrubText('read /home/John...x/y', machine)).toBe('read ~/y')
    expect(scrubText('read /home/John..-x/y', machine)).toBe('read ~/y')
    expect(scrubText('open C:\\Users\\John..Smith\\a', { dir: 'C:\\Users\\John', user: 'John' })).toBe(
      'open ~\\a',
    )
  })

  it('still ends the machine home at a dot that is followed by a space, a quote, a separator or the end', () => {
    expect(scrubText('Cannot read /home/John. Please retry', machine)).toBe('Cannot read ~. Please retry')
    expect(scrubText("open '/home/John.'", machine)).toBe("open '~.'")
    expect(scrubText('open /home/John.\n', machine)).toBe('open ~.\n')
    expect(scrubText('open C:\\Users\\John.Smith', { dir: 'C:\\Users\\John', user: 'John' })).toBe('open ~')
    expect(scrubText('open C:\\Users\\John.', { dir: 'C:\\Users\\John', user: 'John' })).toBe('open ~.')
  })

  it('ends the machine home at a dot that is followed by punctuation, so the words after it keep (R2)', () => {
    expect(scrubText('read /home/John.] z', machine)).toBe('read ~.] z')
    expect(scrubText('read /home/John.? z', machine)).toBe('read ~.? z')
    expect(scrubText('read /home/John.> z', machine)).toBe('read ~.> z')
    expect(scrubText('read /home/John.! z', machine)).toBe('read ~.! z')
    expect(scrubText('read "/home/John." z', machine)).toBe('read "~." z')
    expect(scrubText("read '/home/John.' z", machine)).toBe("read '~.' z")
  })
})

describe('scrubText: a password with a raw at sign or a slash, and an e-mail in a query (R1, R2)', () => {
  it('removes a password that holds a raw at sign, up to the last at sign before the host', () => {
    expect(scrubText('https://deploy:Tr0ub@dor!9@git.example.com/repo.git')).toBe(
      'https://[removed]@git.example.com/repo.git',
    )
  })

  it('removes a password that holds a slash, up to the at sign before the host', () => {
    expect(scrubText('https://deploy:Tr0u/b@dor!9@git.example.com/repo.git')).toBe(
      'https://[removed]@git.example.com/repo.git',
    )
  })

  it('keeps the host of an address whose query holds an e-mail address with no slash after the host', () => {
    expect(scrubText('https://example.com?email=bob@corp.com')).toBe('https://example.com?email=[email]')
  })
})

describe('scrubText: a long secret after an equals sign or a colon, with a slash or a plus (R4)', () => {
  it('removes a signed URL signature and an AWS-style key after an equals sign, with no key name', () => {
    expect(scrubText('https://bucket.example/obj?sig=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')).toBe(
      'https://bucket.example/obj?sig=[secret]',
    )
    expect(scrubText('val creds.ref=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY end')).toBe(
      'val creds.ref=[secret] end',
    )
  })

  it('removes an AWS-style key after a colon, with no key name', () => {
    expect(scrubText('val:wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY end')).toBe('val:[secret] end')
  })

  it('keeps ordinary query values', () => {
    const text = 'GET /api/tickets?page=2&q=hello world'
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubText: a long mixed token with a plus after a slash in a URL path (R5)', () => {
  it('removes a 40-character token with a plus after a slash in a URL path, and keeps the host', () => {
    expect(scrubText('POST https://hook.example.com/AbCdEf1234GhIj5678+KlMnOp9012QrStUv3456WxYz end')).toBe(
      'POST https://hook.example.com/[secret] end',
    )
  })

  it('keeps an absolute path of 40 characters with digits and letters but no plus or equals sign', () => {
    const text = 'at /opt/build/Ab12Cd34Ef56/Gh78Ij90Kl12/Mn34Op56Qr78/index.js'
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubText: a password or user name with a question mark or a hash sign (R2)', () => {
  it('removes a password with a question mark or a hash sign after a user name with a colon', () => {
    expect(scrubText('git clone https://deploy:p?ss@git.example.com/repo.git')).toBe(
      'git clone https://[removed]@git.example.com/repo.git',
    )
    expect(scrubText('https://admin:hunter#2@10.0.0.5/')).toBe('https://[removed]@10.0.0.5/')
    expect(scrubText('postgres://app:s3cr?t@db:5432/app')).toBe('postgres://[removed]@db:5432/app')
  })

  it('keeps the host of an address whose query holds an e-mail address, with or without a port', () => {
    expect(scrubText('https://example.com?email=bob@corp.com')).toBe('https://example.com?email=[email]')
    expect(scrubText('https://example.com:8080?email=bob@corp.com')).toBe(
      'https://example.com:8080?email=[email]',
    )
    expect(scrubText('https://example.com:x?email=bob@corp.com')).toBe('https://example.com:x?email=[email]')
  })

  it('keeps a host, a port and a path with no credential in them', () => {
    const text = 'GET https://example.com:8443/api/v1/users?id=7#top'
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubText: a digit-led password with a question mark or a hash sign before an at sign (R2)', () => {
  it('removes the userinfo whole when the digits are followed by a question mark or a hash sign and an at sign', () => {
    expect(scrubText('https://deploy:12345?abc@git.example.com/repo')).toBe(
      'https://[removed]@git.example.com/repo',
    )
    expect(scrubText('https://deploy:12345#k@git.example.com/repo')).toBe(
      'https://[removed]@git.example.com/repo',
    )
    expect(scrubText('clone https://user:1234?x@host/p')).toBe('clone https://[removed]@host/p')
  })

  it('keeps the port of an address with no at sign after it, before a path, a query or the end', () => {
    expect(scrubText('GET https://host:12345/path')).toBe('GET https://host:12345/path')
    expect(scrubText('GET https://host:12345')).toBe('GET https://host:12345')
    expect(scrubText('GET https://host:12345?x=1')).toBe('GET https://host:12345?x=1')
  })

  it('keeps the host of an address whose query holds an e-mail address after a port', () => {
    expect(scrubText('GET https://example.com:8080?email=bob@corp.com')).toBe(
      'GET https://example.com:8080?email=[email]',
    )
  })
})

describe('scrubText: a percent-encoded signature and a slash-led key after a key name (R3, R7)', () => {
  const signature = 'kJ3Rz9xQ2mN7pL0aB5cD8eF1gH4iJ6kM%2BvX%2FyZ0qW1eR37oP9sA2dF4gH6jK%3D'

  it('removes a percent-encoded signature after Signature= whole', () => {
    expect(signature).toHaveLength(67)
    expect(
      scrubText(`GET https://storage.example.com/bucket/obj.png?Expires=1798761600&Signature=${signature}`),
    ).toBe('GET https://storage.example.com/bucket/obj.png?Expires=1798761600&Signature=[secret]')
  })

  it('keeps an ordinary query value with percent-encoded characters', () => {
    const text = 'GET /api/tickets?q=hello%20world%2Fnote&page=2'
    expect(scrubText(text)).toBe(text)
  })

  it('removes an AWS-style key that starts with a slash after sig= or a colon-form signature key', () => {
    const key = '/wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKE'
    expect(key).toHaveLength(40)
    expect(scrubText(`https://bucket.example/obj?sig=${key}`)).toBe('https://bucket.example/obj?sig=[secret]')
    expect(scrubText(`signature: ${key} end`)).toBe('signature: [secret] end')
  })

  it('keeps an absolute stack-frame path of the same length with no key name in front of it', () => {
    const text = 'at load (/wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKE)'
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubText: a quoted slash-led signature value after a signature key (R3)', () => {
  const key = '/wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKE'

  it('removes a quoted slash-led value after signature: and sig= in a plain line', () => {
    expect(scrubText(`{"signature":"${key}"}`)).toBe('{"signature":"[secret]"}')
    expect(scrubText(`"sig": "${key}"`)).toBe('"sig": "[secret]"')
    expect(scrubText(`sig="${key}"`)).toBe('sig="[secret]"')
    expect(scrubText(`sig='${key}'`)).toBe("sig='[secret]'")
  })

  it('removes a quoted slash-led value in a JSON text logged inside a JSON line', () => {
    const line = `{"msg":"ask \\"signature\\":\\"${key}\\" now"}`
    expect(scrubText(line)).toBe('{"msg":"ask \\"signature\\":\\"[secret]\\" now"}')
  })

  it('keeps an absolute stack-frame path after the same key name in an unrelated text', () => {
    const text = '    at signature check (/wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKE)'
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubText: a JSON-escaped slash-led signature value (R2)', () => {
  // The value as a JSON encoder writes its slashes: each one after a backslash.
  const escaped = String.raw`\/wJalrXUtnFEMI\/K7MDENG\/bPxRfiCYEXAMPLEKEY`
  // The same value inside a JSON text logged in a JSON line: each backslash is doubled.
  const nested = String.raw`\\/wJalrXUtnFEMI\\/K7MDENG\\/bPxRfiCYEXAMPLEKEY`

  it('removes an escaped-slash value after a signature key in a plain line', () => {
    expect(scrubText(`{"signature":"${escaped}"}`)).toBe('{"signature":"[secret]"}')
    expect(scrubText(`"sig": "${escaped}"`)).toBe('"sig": "[secret]"')
  })

  it('removes an escaped-slash value in a JSON text logged inside a JSON line', () => {
    const line = String.raw`{"msg":"ask \"signature\":\"${escaped}\" now"}`
    expect(scrubText(line)).toBe(String.raw`{"msg":"ask \"signature\":\"[secret]\" now"}`)
  })

  it('removes a doubly escaped slash value in a JSON text logged inside a JSON line', () => {
    const line = String.raw`{"msg":"ask \"signature\":\"${nested}\" now"}`
    expect(scrubText(line)).toBe(String.raw`{"msg":"ask \"signature\":\"[secret]\" now"}`)
  })

  it('removes an unquoted escaped-slash value without a stray backslash', () => {
    expect(scrubText(String.raw`signature=${escaped} end`)).toBe('signature=[secret] end')
  })

  it('keeps an escaped-slash stack-frame path after the same key name in an unrelated text', () => {
    const text = String.raw`    at signature check (\/wJalrXUtnFEMI\/K7MDENG\/bPxRfiCYEXAMPLEKEY)`
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubText: a long run of backslashes after a secret key name (R1, round 16)', () => {
  it('scrubs a run of 64,000 backslashes after a key name in well under a second', () => {
    const backslashes = '\\'.repeat(64_000)
    for (const text of [`signature=${backslashes}x`, `{"token":"${backslashes}x`, `key: ${backslashes}`]) {
      const started = performance.now()
      scrubText(text)
      expect(performance.now() - started).toBeLessThan(1000)
    }
  })

  it('keeps the escaped-slash cases after the change', () => {
    const escaped = String.raw`\/wJalrXUtnFEMI\/K7MDENG\/bPxRfiCYEXAMPLEKEY`
    expect(scrubText(String.raw`signature=${escaped} end`)).toBe('signature=[secret] end')
    expect(scrubText(String.raw`{"signature":\"${escaped}\"}`)).toBe(String.raw`{"signature":\"[secret]\"}`)
  })
})

describe('scrubText: a long run of slashes or backslashes under a machine home folder (R5, round 16)', () => {
  const home = { dir: '/home/node', user: 'node' }

  it('scrubs a run of 60,000 slashes or backslashes in well under a second', () => {
    for (const run of ['/', '\\']) {
      for (const text of [`x${run.repeat(60_000)}`, `${run.repeat(60_000)}x`, `x${run.repeat(60_000)}home`]) {
        const started = performance.now()
        scrubText(text, home)
        expect(performance.now() - started).toBeLessThan(1000)
      }
    }
  })

  it('keeps the home folder results: the home folder becomes ~, in any form, and another folder keeps its name', () => {
    expect(scrubText('at /home/node/app/x.mjs:1:2', home)).toBe('at ~/app/x.mjs:1:2')
    expect(scrubText('at \\home\\node\\app\\x.mjs', home)).toBe('at ~\\app\\x.mjs')
    expect(scrubText(String.raw`{"m":"at \/home\/node\/x.mjs"}`, home)).toBe(String.raw`{"m":"at ~\/x.mjs"}`)
    expect(scrubText('////home/node/x', home)).toBe('~/x')
    expect(scrubText('at /home/alice/x.mjs', home)).toBe('at ~/x.mjs')
    expect(scrubText('at C:\\Users\\node\\x.mjs', home)).toBe('at ~\\x.mjs')
  })
})
