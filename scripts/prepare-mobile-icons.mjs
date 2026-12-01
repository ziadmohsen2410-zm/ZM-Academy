import sharp from 'sharp';
import { copyFile } from 'node:fs/promises';

const source = 'assets/academy-logo.jpg';
const image = sharp(source).rotate().resize(1024, 1024, {
  fit: 'contain',
  background: '#071226'
});
await image.png().toFile('assets/icon.png');
await sharp('assets/icon.png').resize(2732, 2732, {
  fit: 'contain',
  background: '#071226'
}).png().toFile('assets/splash.png');
console.log('Prepared square ZM Academy icon and splash source from the approved academy logo.');
