import { describe, expect, it } from 'vitest'

import { addressOf, linksItself } from './address'

describe('addressOf', () => {
  it('keeps an address that is whole', () => {
    expect(addressOf('https://example.org/a?b=c#d')).toBe('https://example.org/a?b=c#d')
    expect(addressOf(' http://example.org ')).toBe('http://example.org')
    expect(addressOf('mailto:ana@example.org')).toBe('mailto:ana@example.org')
  })

  it('takes a web address without its https, which would be a page of the board otherwise', () => {
    expect(addressOf('example.org')).toBe('https://example.org')
    expect(addressOf('www.example.org/a/b')).toBe('https://www.example.org/a/b')
    expect(addressOf('example.org:8443/x')).toBe('https://example.org:8443/x')
    expect(addressOf('münchen.de')).toBe('https://münchen.de')
  })

  it('takes a mail address, this machine, and a page of the board', () => {
    expect(addressOf('ana@example.org')).toBe('mailto:ana@example.org')
    expect(addressOf('localhost:3000/login')).toBe('http://localhost:3000/login')
    expect(addressOf('127.0.0.1:47101')).toBe('http://127.0.0.1:47101')
    expect(addressOf('/projects/1/features/12')).toBe('/projects/1/features/12')
    expect(addressOf('#update-7')).toBe('#update-7')
  })

  it('writes a space inside an address so that it stays one', () => {
    expect(addressOf('https://example.org/a b')).toBe('https://example.org/a%20b')
  })

  it('refuses what is no address, or one the board does not open', () => {
    for (const no of [
      '',
      '   ',
      'song',
      'two words',
      'https://',
      'javascript:alert(1)',
      'file:///etc/passwd',
    ])
      expect(addressOf(no), no).toBeNull()
    expect(addressOf('//example.org')).toBeNull()
  })
})

describe('linksItself', () => {
  it('is an address one can mean only as an address', () => {
    for (const yes of [
      'https://example.org/a',
      'http://localhost:3000',
      'www.example.net',
      'example.org',
      'docs.example.com/start?x=1',
      'ana@example.net',
    ])
      expect(linksItself(yes), yes).toBe(true)
  })

  it('is not a file, a method or a package, whatever the web calls its countries', () => {
    for (const no of [
      'README.md',
      'build.sh',
      'main.py',
      'index.rs',
      'Array.map',
      'socket.io',
      'ASP.NET',
      'v1.2.app',
    ])
      expect(linksItself(no), no).toBe(false)
  })
})
