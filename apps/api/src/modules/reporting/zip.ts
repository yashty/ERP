import { crc32, deflateRawSync } from 'node:zlib';

/** Sizes in a plain zip file are 32 bits wide. We stop long before that. */
const MAX_BYTES = 500 * 1024 * 1024;
const MAX_FILES = 1000;
/** 1 January 1980, the first date a zip can hold. Real dates would make equal data give unequal files. */
const DATE = 0x0021;

/** Builds a zip file part by part, so that only the packed bytes stay in memory. */
export class Zip {
  private readonly parts: Buffer[] = [];
  private readonly directory: Buffer[] = [];
  private offset = 0;

  add(name: string, content: string | Buffer): void {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    if (this.offset + packed.length > MAX_BYTES || data.length > MAX_BYTES || this.directory.length >= MAX_FILES) {
      throw new Error('The export is too big for one file');
    }
    const fileName = Buffer.from(name, 'utf8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // Needs zip version 2.0
    common.writeUInt16LE(0x0800, 2); // Names are UTF-8
    common.writeUInt16LE(8, 4); // Deflate
    common.writeUInt16LE(0, 6);
    common.writeUInt16LE(DATE, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(fileName.length, 22);
    this.parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, fileName, packed);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(this.offset, 10);
    this.directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, fileName);
    this.offset += 4 + common.length + fileName.length + packed.length;
  }

  finish(): Buffer {
    const directory = Buffer.concat(this.directory);
    const count = this.directory.length / 4;
    const end = Buffer.alloc(18);
    end.writeUInt16LE(count, 4);
    end.writeUInt16LE(count, 6);
    end.writeUInt32LE(directory.length, 8);
    end.writeUInt32LE(this.offset, 12);
    return Buffer.concat([...this.parts, directory, Buffer.from('PK\x05\x06', 'latin1'), end]);
  }
}
