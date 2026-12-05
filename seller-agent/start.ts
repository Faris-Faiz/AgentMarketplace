import { createWriter } from './model.ts';
import { sellerServer } from './service.ts';
import { fixture } from './fixture.ts';
import { createIntentGuard } from './intent.ts';

const buyerToken = process.env.DEMO_BUYER_TOKEN;
const sellerToken = process.env.DEMO_SELLER_TOKEN;
if (!buyerToken || !sellerToken || buyerToken.length < 24 || sellerToken.length < 24
    || buyerToken === sellerToken) throw new Error('Set distinct demo bearer tokens of at least 24 characters');
const port = Number(process.env.SELLER_PORT ?? 4310);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SELLER_PORT');
const url = `http://127.0.0.1:${port}`;
const server = sellerServer({
  ...fixture(), buyerToken, sellerToken, url, write: createWriter(),
  guard: createIntentGuard(createWriter('glm-5.3')),
});
server.listen(port, '127.0.0.1', () => console.log('Seller demo listening at ' + url));
