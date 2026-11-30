'use strict';
const { unzipSync, zipSync, strFromU8, strToU8 } = require('fflate');
const { decimalAmount } = require('./reportExport');

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006';
const chartNs = `${drawing}/chart`;
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const escapeXml = (value) => String(value)
  // eslint-disable-next-line no-control-regex -- XML 1.0 excludes these control characters.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const relationship = (id, type, target) => `<Relationship Id="rId${id}" Type="${office}/${type}" Target="${target}"/>`;
const relationships = (items) => `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`;
const points = (values) => `<c:ptCount val="${values.length}"/>${values.map((value, i) => `<c:pt idx="${i}"><c:v>${escapeXml(value)}</c:v></c:pt>`).join('')}`;
const labelStyle = '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000"><a:solidFill><a:srgbClr val="374D46"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="es-CO"/></a:p></c:txPr>';
const axisLabels = `<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${labelStyle}`;

function chartXml({ title, labels, series, horizontal }, currency) {
  const direction = horizontal ? 'bar' : 'col';
  const seriesXml = series.map(({ name, color, values }, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>
    <c:tx><c:v>${name}</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>
    <c:cat><c:strLit>${points(labels)}</c:strLit></c:cat>
    <c:val><c:numLit><c:formatCode>0.00</c:formatCode>${points(values.map(decimalAmount))}</c:numLit></c:val></c:ser>`).join('');
  const legend = series.length > 1 ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/>${labelStyle}</c:legend>` : '';
  const axisPosition = horizontal ? 'l' : 'b';
  const valuePosition = horizontal ? 'b' : 'l';
  return `${xml}<c:chartSpace xmlns:c="${chartNs}" xmlns:a="${drawing}/main">
    <c:lang val="es-CO"/><c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="es-CO" sz="1400" b="1"><a:solidFill><a:srgbClr val="10241E"/></a:solidFill></a:rPr><a:t>${title} (${currency})</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
    <c:plotArea><c:layout/><c:barChart><c:barDir val="${direction}"/><c:grouping val="clustered"/><c:varyColors val="0"/>
    ${seriesXml}<c:gapWidth val="55"/><c:axId val="100"/><c:axId val="200"/></c:barChart>
    <c:catAx><c:axId val="100"/><c:scaling><c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/>
    <c:axPos val="${axisPosition}"/>${axisLabels}<c:crossAx val="200"/><c:crosses val="autoZero"/>
    <c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx>
    <c:valAx><c:axId val="200"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling><c:delete val="0"/>
    <c:axPos val="${valuePosition}"/><c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="DCE8E2"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="#,##0.00" sourceLinked="0"/>
    ${axisLabels}<c:crossAx val="100"/><c:crosses val="${horizontal ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx></c:plotArea>
    ${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="zero"/></c:chart>${labelStyle}</c:chartSpace>`;
}

function anchor(chart, id) {
  const marker = (tag, col, row) => `<xdr:${tag}><xdr:col>${col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${tag}>`;
  return `<xdr:twoCellAnchor editAs="oneCell">${marker('from', 0, chart.top)}${marker('to', 10, chart.bottom)}
    <xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${chart.title}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
    <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${chartNs}"><c:chart r:id="rId${id}"/></a:graphicData></a:graphic></xdr:graphicFrame>
    <xdr:clientData/></xdr:twoCellAnchor>`;
}

// ExcelJS writes the workbook and its styles. The drawing parts add native Excel charts.
function addReportCharts(buffer, report) {
  const charts = [];
  const { categoryChart, monthly } = report;
  if (categoryChart.length) charts.push({ title: 'Gastos por categoría', horizontal: true, top: 10, bottom: 26,
    labels: categoryChart.map((c) => c.name), series: [{ name: 'Gastos', color: '0A8764', values: categoryChart.map((c) => c.spent) }] });
  if (monthly.some((p) => p.count)) {
    const top = charts.length ? 27 : 12;
    charts.push({ title: 'Evolución mensual', top, bottom: top + 17, labels: monthly.map((p) => p.label), series: [
      { name: 'Ingresos', color: '0A8764', values: monthly.map((p) => p.income) },
      { name: 'Gastos', color: 'C93A35', values: monthly.map((p) => p.spent) },
    ] });
  }
  if (!charts.length) return Buffer.from(buffer);

  const parts = unzipSync(new Uint8Array(buffer));
  const write = (path, content) => { parts[path] = strToU8(content); };
  const append = (path, close, content) => write(path, strFromU8(parts[path]).replace(close, `${content}${close}`));
  write('xl/drawings/drawing1.xml', `${xml}<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main" xmlns:c="${chartNs}" xmlns:r="${office}">${charts.map((item, index) => anchor(item, index + 1)).join('')}</xdr:wsDr>`);
  write('xl/drawings/_rels/drawing1.xml.rels', relationships(charts.map((_, i) => relationship(i + 1, 'chart', `../charts/chart${i + 1}.xml`))));
  write('xl/worksheets/_rels/sheet1.xml.rels', relationships([relationship(1, 'drawing', '../drawings/drawing1.xml')]));
  append('xl/worksheets/sheet1.xml', '</worksheet>', '<drawing r:id="rId1"/>');
  const contentType = (path, type) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;
  const overrides = [contentType('drawings/drawing1.xml', 'drawing')];
  charts.forEach((item, i) => {
    const path = `charts/chart${i + 1}.xml`;
    write(`xl/${path}`, chartXml(item, report.currency));
    overrides.push(contentType(path, 'drawingml.chart'));
  });
  append('[Content_Types].xml', '</Types>', overrides.join(''));
  return Buffer.from(zipSync(parts, { level: 4 }));
}

module.exports = { addReportCharts };
