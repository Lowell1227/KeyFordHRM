/** Small indexed PDF for upload tests. Large fixtures keep their padding in a length-delimited stream. */
export function resumePdfFixture(options: {
  catalog?: string;
  image?: Buffer;
  annotation?: string;
  comment?: string;
  size?: number;
} = {}): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets = [0];
  let offset = parts[0].length;
  function object(value: string | Buffer) {
    offsets.push(offset);
    const part = Buffer.concat([Buffer.from(offsets.length - 1 + ' 0 obj\n'), Buffer.from(value), Buffer.from('\nendobj\n')]);
    parts.push(part);
    offset += part.length;
  }
  object('<< /Type /Catalog /Pages 2 0 R ' + (options.catalog ?? '') + ' >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources ' +
    (options.image ? '<< /XObject << /Photo 4 0 R >> >>' : '<< >>') +
    (options.annotation ? ' /Annots [' + (options.image ? 5 : 4) + ' 0 R]' : '') + ' >>');
  if (options.image) {
    object(Buffer.concat([
      Buffer.from('<< /Type /XObject /Subtype /Image /Filter /DCTDecode /Width 1 /Height 1 /BitsPerComponent 8 ' +
        '/ColorSpace /DeviceRGB /Length ' + options.image.length + ' >>\nstream\n'),
      options.image,
      Buffer.from('\nendstream'),
    ]));
  }
  if (options.annotation) object(options.annotation);
  if (options.comment) object('(' + options.comment + ')');
  const end = (xref: number, entries: number[]) => Buffer.from(
    'xref\n0 ' + entries.length + '\n0000000000 65535 f \n' +
    entries.slice(1).map(x => String(x).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + entries.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n',
  );
  if (options.size !== undefined) {
    const streamDictionary = (length: number) => Buffer.from('<< /Length ' + length + ' >>\nstream\n');
    const trailerLength = end(options.size, [...offsets, offset]).length;
    const streamLength = options.size - offset - trailerLength -
      Buffer.byteLength(offsets.length + ' 0 obj\n\nendstream\nendobj\n') - streamDictionary(options.size).length;
    if (streamLength <= 0) throw new Error('Requested fixture is smaller than its PDF structure');
    object(Buffer.concat([streamDictionary(streamLength), Buffer.alloc(streamLength, 0x20), Buffer.from('\nendstream')]));
  }
  parts.push(end(offset, offsets));
  const pdf = Buffer.concat(parts);
  if (options.size !== undefined && pdf.length !== options.size) throw new Error('PDF fixture size mismatch');
  return pdf;
}
