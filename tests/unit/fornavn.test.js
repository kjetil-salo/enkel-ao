import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);
const { FORNAVN_NOKKEL, hentFornavn, lagretFornavn, merketekst } = await import('../../public/js/fornavn.js');

const EPOST = 'kari@example.org';

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  localStorage.setItem('ao_username', EPOST);
  localStorage.setItem('ao_password', 'x');
  localStorage.setItem('ao_tokens', JSON.stringify({ loginToken: 'L', authCookie: 'A' }));
});

const svar = (data) => fetchMock.mockResolvedValue({ json: async () => data });

describe('fornavn i kontomerket', () => {
  it('viser aldri krøllalfa før navnet er kjent', () => {
    expect(merketekst('k@example.org')).toBe('K');
    expect(merketekst('testalias')).toBe('TE');
  });

  it('hentes én gang og huskes', async () => {
    svar({ fornavn: 'Kari' });
    expect(await hentFornavn()).toBe(true);
    expect(await hentFornavn()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(merketekst(EPOST)).toBe('Kari');
  });

  it('vises ikke for en annen konto', async () => {
    svar({ fornavn: 'Kari' });
    await hentFornavn();
    expect(lagretFornavn('ola@example.org')).toBe('');
  });

  it('lagres ikke når kontoen byttes mens svaret er underveis', async () => {
    fetchMock.mockImplementation(async () => {
      localStorage.setItem('ao_username', 'ola@example.org');
      return { json: async () => ({ fornavn: 'Kari' }) };
    });
    expect(await hentFornavn()).toBe(false);
    expect(localStorage.getItem(FORNAVN_NOKKEL)).toBeNull();
  });

  it('spør ikke på nytt med en gang når AO ikke ga noe navn', async () => {
    svar({ fornavn: null });
    await hentFornavn();
    await hentFornavn();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await hentFornavn({ force: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('korter ned lange navn', () => {
    localStorage.setItem(FORNAVN_NOKKEL, JSON.stringify({ konto: EPOST, navn: 'Anne-Margrethe', ts: 0 }));
    expect(merketekst(EPOST)).toBe('Anne-Margre…');
  });
});
