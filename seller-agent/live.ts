import { createWriter } from './model.ts';
const write = createWriter();
const description = await write(
  'Write one short marketplace listing description. Use only the supplied facts.',
  { title: 'Sony headphones', color: 'black', condition: 'Used' },
);
if (!/Sony/i.test(description)) throw new Error('Listing draft missed the product');
console.log('Pi / GLM live smoke passed:', description);
