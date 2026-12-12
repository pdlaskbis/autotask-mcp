// autotask_create_quote and the required opportunityID.
//
// Autotask rejects every quote without an opportunity:
//   "Value does not exist for the required field opportunityID."
// The tool used to fill opportunityId only through an elicitation prompt.
// claude.ai cannot show that prompt, so the quote went out without one and
// failed every time (Chris Smith, 2026-12-11; querela #197). These tests pin
// the replacement: use the single active opportunity, otherwise stop with a
// plain error that names the choices, and never create one silently.
//
// Also pins companyId 0 (our own company): it used to read as "no company"
// because the checks were falsy, which skipped the QuoteLocation step.

jest.mock('autotask-node', () => ({
  AutotaskClient: {
    create: jest.fn().mockRejectedValue(new Error('Mock: Cannot connect to Autotask API'))
  }
}));

import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { AutotaskService } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

const logger = new Logger('error');

const config: McpServerConfig = {
  name: 'test-server',
  version: '0.0.0',
  autotask: {
    username: 'user@example.com',
    secret: 'secret',
    integrationCode: 'integration-code',
    apiUrl: 'https://webservices5.autotask.net/ATServicesRest/',
  },
};

function makeHandler(opps: Array<{ id: number; title?: string; companyID?: number }>) {
  const service = new AutotaskService(config, logger);
  // Rows default to the company asked about, as a correctly filtered search returns.
  const searchSpy = jest.spyOn(service, 'searchOpportunities').mockImplementation(async (o: any) =>
    opps.map(r => ({ companyID: o.companyId, ...r })) as any);
  const createSpy = jest.spyOn(service, 'createQuote').mockResolvedValue(7800);
  const createOppSpy = jest.spyOn(service, 'createOpportunity');
  const handler = new AutotaskToolHandler(service, logger);
  return { handler, searchSpy, createSpy, createOppSpy };
}

function text(result: any): string {
  return (result.content[0] as any).text;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('autotask_create_quote opportunity resolution', () => {
  test('passes an explicit opportunityId straight through without searching', async () => {
    const { handler, searchSpy, createSpy } = makeHandler([]);

    const result = await handler.callTool('autotask_create_quote', { companyId: 29684330, opportunityId: 555, name: 'Q' });

    expect(result.isError).toBeFalsy();
    expect(searchSpy).not.toHaveBeenCalled();
    expect(createSpy.mock.calls[0][0]).toMatchObject({ companyID: 29684330, opportunityID: 555 });
  });

  test('uses the only active opportunity and says so', async () => {
    const { handler, searchSpy, createSpy } = makeHandler([{ id: 30246616, title: 'Fiber + phones' }]);

    const result = await handler.callTool('autotask_create_quote', { companyId: 29809949, name: 'Q' });

    expect(result.isError).toBeFalsy();
    expect(searchSpy).toHaveBeenCalledWith(expect.objectContaining({ companyId: 29809949, status: 1 }));
    expect(createSpy.mock.calls[0][0].opportunityID).toBe(30246616);
    expect(text(result)).toMatch(/30246616/);
  });

  test('several active opportunities and no prompt available: stops and lists them, creates nothing', async () => {
    const { handler, createSpy, createOppSpy } = makeHandler([
      { id: 1, title: 'Servers' },
      { id: 2, title: 'Laptops' },
    ]);

    const result = await handler.callTool('autotask_create_quote', { companyId: 30240119, name: 'Q' });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/2 active opportunities/);
    expect(text(result)).toMatch(/1 \(Servers\)/);
    expect(text(result)).toMatch(/2 \(Laptops\)/);
    expect(createSpy).not.toHaveBeenCalled();
    expect(createOppSpy).not.toHaveBeenCalled();
  });

  test('no active opportunity: stops, points at autotask_create_opportunity, creates nothing', async () => {
    const { handler, createSpy, createOppSpy } = makeHandler([]);

    const result = await handler.callTool('autotask_create_quote', { companyId: 30240119, name: 'Q' });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/no active opportunity/);
    expect(text(result)).toMatch(/autotask_create_opportunity/);
    expect(createSpy).not.toHaveBeenCalled();
    expect(createOppSpy).not.toHaveBeenCalled();
  });

  test('companyId 0 (our own company) is treated as a real company', async () => {
    const { handler, searchSpy, createSpy } = makeHandler([{ id: 42, title: 'Internal' }]);

    const result = await handler.callTool('autotask_create_quote', { companyId: 0, name: 'Q' });

    expect(result.isError).toBeFalsy();
    expect(searchSpy).toHaveBeenCalledWith(expect.objectContaining({ companyId: 0 }));
    expect(createSpy.mock.calls[0][0]).toMatchObject({ companyID: 0, opportunityID: 42 });
  });

  test('the tool description tells the caller an opportunity is required', () => {
    const tool = TOOL_DEFINITIONS.find(t => t.name === 'autotask_create_quote')!;
    expect(tool.description).toMatch(/requires every quote to be attached to an opportunity/);
  });
});

describe('company 0 and other companies\' opportunities', () => {
  test('an opportunity belonging to another company is never used', async () => {
    const { handler, createSpy } = makeHandler([{ id: 30246362, title: 'Server Quote', companyID: 29684330 }]);

    const result = await handler.callTool('autotask_create_quote', { companyId: 0, name: 'Q' });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/no active opportunity/);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test.each(['searchOpportunities', 'searchQuotes'] as const)('%s keeps the companyID filter for company 0', async (method) => {
    const service = new AutotaskService(config, logger);
    const bodies: any[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.body) bodies.push(JSON.parse(init.body as string));
      const b = { items: [], pageDetails: { count: 0, nextPageUrl: null } };
      return { ok: true, status: 200, text: async () => JSON.stringify(b), json: async () => b } as unknown as Response;
    });

    await (service as any)[method]({ companyId: 0 });

    const filters = JSON.stringify(bodies);
    expect(filters).toMatch(/"field":"companyID","op":"eq","value":0|"op":"eq","field":"companyID","value":0/);
  });
});

describe('createQuote QuoteLocation step', () => {
  test('companyID 0 still gets its QuoteLocation snapshot', async () => {
    const service = new AutotaskService(config, logger);
    const calls: Array<{ method: string; url: string; body: any }> = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : (input as URL).toString();
      const method = (init?.method || 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ method, url, body });
      const reply = (b: any) => ({ ok: true, status: 200, text: async () => JSON.stringify(b), json: async () => b } as unknown as Response);
      if (method === 'GET' && /\/Companies\/0$/.test(url)) {
        return reply({ item: { id: 0, address1: '21530 Professional Drive', city: 'Robertsdale', state: 'AL', postalCode: '36567' } });
      }
      if (method === 'POST' && url.endsWith('/QuoteLocations')) return reply({ itemId: 901 });
      if (method === 'POST' && url.endsWith('/Quotes')) return reply({ itemId: 7800 });
      return reply({});
    });

    const id = await service.createQuote({ companyID: 0, opportunityID: 42, name: 'Q' } as any);

    expect(id).toBe(7800);
    const quotePost = calls.find(c => c.method === 'POST' && c.url.endsWith('/Quotes'))!;
    expect(quotePost.body).toMatchObject({ billToLocationID: 901, shipToLocationID: 901, soldToLocationID: 901 });
  });
});
