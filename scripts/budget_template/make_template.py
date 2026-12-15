"""
Turn the SADP "Milestone N Budget Allocation" Word file into a docxtemplater
template for the tracker's Budget Allocation module.

Usage:
    python3 -I scripts/budget_template/make_template.py SOURCE.docx public/templates/budget-allocation.docx

Only the text of specific runs is swapped for {tags}; every paragraph, table,
border, font, shading and the A4-landscape section stay exactly as in the
source file. The data rows of the table collapse to one looping row
({#lines} … {/lines}) that docxtemplater repeats once per budget item.

Tags filled by src/lib/budget-docs.ts:
  round, milestone_no, version_line, district, beneficiary, project_number, milestone_amount,
  beneficiary_rep, sp_rep, pfo, and per line: item, budgeted, quoted_amounts,
  quoted_suppliers, proposed, variance, comments.
"""
import sys
import zipfile
from lxml import etree

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
NS = {'w': W}


def q(tag):
    return '{%s}%s' % (W, tag)


def runs(p):
    return p.findall('.//w:r', NS)


def run_text(r):
    return ''.join(t.text or '' for t in r.findall('w:t', NS))


def set_run_text(r, text):
    """Replace a run's content (text/tabs/breaks) with a single <w:t>."""
    for child in list(r):
        if child.tag != q('rPr'):
            r.remove(child)
    t = etree.SubElement(r, q('t'))
    t.text = text
    t.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')


def expect(cond, msg):
    if not cond:
        raise SystemExit('Template layout not as expected: ' + msg)


def find_run(p, text, start=0):
    rs = runs(p)
    for i in range(start, len(rs)):
        if run_text(rs[i]) == text:
            return i
    raise SystemExit('run %r not found in paragraph %r' % (text, ''.join(run_text(r) for r in rs)))


def para_text(p):
    return ''.join(run_text(r) for r in runs(p))


def main(src, dst):
    zin = zipfile.ZipFile(src)
    xml = zin.read('word/document.xml')
    root = etree.fromstring(xml)
    body = root.find('w:body', NS)
    blocks = list(body)
    paras = [b for b in blocks if b.tag == q('p')]

    def para_starting(prefix):
        for p in paras:
            if para_text(p).strip().startswith(prefix):
                return p
        raise SystemExit('paragraph starting %r not found' % prefix)

    # ---- Header paragraphs --------------------------------------------------
    p = para_starting('ROUND')
    rs = runs(p)
    set_run_text(rs[find_run(p, '3')], '{round}')

    p = para_starting('Milestone')
    rs = runs(p)
    set_run_text(rs[find_run(p, '2')], '{milestone_no}')

    # Version + date line under the title ("Version 2 · 05 December 2026"),
    # styled like the title's first (black) run, a little smaller.
    import copy
    vp = copy.deepcopy(p)
    vruns = runs(vp)
    set_run_text(vruns[0], '{version_line}')
    for r in vruns[1:]:
        r.getparent().remove(r)
    rpr = vruns[0].find('w:rPr', NS)
    if rpr is None:
        rpr = etree.SubElement(vruns[0], q('rPr'))
        vruns[0].insert(0, rpr)
    for tag in ('sz', 'szCs'):
        for el in rpr.findall('w:' + tag, NS):
            rpr.remove(el)
        el = etree.SubElement(rpr, q(tag))
        el.set(q('val'), '18')  # 9 pt
    i_ = etree.SubElement(rpr, q('i'))
    p.addnext(vp)

    p = para_starting('DISTRICT')
    rs = runs(p)
    i = [k for k, r in enumerate(rs) if 'MASERU' in run_text(r)]
    expect(len(i) == 1, 'district run')
    set_run_text(rs[i[0]], run_text(rs[i[0]]).replace('MASERU', '{district}'))

    p = para_starting('NAME OF')
    rs = runs(p)
    i = find_run(p, 'MASOTSA GROUP OF ')
    set_run_text(rs[i], '{beneficiary}')
    # following name runs up to the padding spaces
    k = i + 1
    while run_text(rs[k]).strip():
        set_run_text(rs[k], '')
        k += 1
    set_run_text(rs[find_run(p, '2024013')], '{project_number}')

    # ---- Signatures -----------------------------------------------------------
    p = para_starting('On Behalf of the Beneficiary')
    rs = runs(p)
    i = find_run(p, 'Ranthako')
    set_run_text(rs[i], '{beneficiary_rep}')
    set_run_text(rs[i + 1], '')  # ' Masotsa'
    i = [k for k, r in enumerate(rs) if 'Palesa Mabaso' in run_text(r)]
    expect(len(i) == 1, 'service provider name run')
    set_run_text(rs[i[0]], run_text(rs[i[0]]).replace('Palesa Mabaso', '{sp_rep}'))

    p = para_starting('On Behalf of the (SADP) PFO')
    rs = runs(p)
    i = [k for k, r in enumerate(rs) if run_text(r).endswith('Mopeli ')]
    expect(len(i) == 1, 'PFO run')
    set_run_text(rs[i[0]], run_text(rs[i[0]]).replace('Mopeli ', '{pfo}'))
    set_run_text(rs[i[0] + 1], '')  # 'Mphoto'

    # ---- Table ----------------------------------------------------------------
    tbl = body.find('w:tbl', NS)
    trs = tbl.findall('w:tr', NS)
    expect(len(trs) == 7, 'table should have 7 rows')

    # Row 0: milestone amount + milestone number
    p = trs[0].find('.//w:p', NS)
    rs = runs(p)
    i = find_run(p, 'M2')
    set_run_text(rs[i], '{milestone_amount}')
    k = i + 1
    while run_text(rs[k]).strip():
        set_run_text(rs[k], '')
        k += 1
    j = find_run(p, '2', k)
    set_run_text(rs[j], '{milestone_no}')

    # Rows 2..6 are data. Keep row 5 (simplest: one paragraph per cell) as the
    # loop row; drop the others.
    loop_row = trs[5]
    for r in (trs[2], trs[3], trs[4], trs[6]):
        tbl.remove(r)

    tags = ['item', 'budgeted', 'quoted_amounts', 'quoted_suppliers', 'proposed', 'variance', 'comments']
    cells = loop_row.findall('w:tc', NS)
    expect(len(cells) == 7, 'loop row cells')
    for n, (tc, tag) in enumerate(zip(cells, tags)):
        ps = tc.findall('w:p', NS)
        for extra in ps[1:]:
            tc.remove(extra)
        p = ps[0]
        # Drop list numbering (the sample row's supplier cell was a numbered
        # list, which would otherwise count on across every generated row).
        for el in p.findall('w:pPr/w:numPr', NS) + p.findall('w:pPr/w:ind', NS) + p.findall('w:pPr/w:pStyle', NS):
            el.getparent().remove(el)
        rs = runs(p)
        expect(rs, 'cell %d has a run' % n)
        text = '{%s}' % tag
        if n == 0:
            text = '{#lines}' + text
        if n == len(cells) - 1:
            text = text + '{/lines}'
        set_run_text(rs[0], text)
        for r in rs[1:]:
            r.getparent().remove(r)

    out = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)

    zout = zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED)
    for item in zin.infolist():
        data = out if item.filename == 'word/document.xml' else zin.read(item.filename)
        if item.filename == 'docProps/core.xml':
            # don't carry the source author/editor metadata into every export
            core = etree.fromstring(data)
            for el in core:
                if el.tag.endswith('}creator') or el.tag.endswith('}lastModifiedBy'):
                    el.text = '4D Climate Solutions'
            data = etree.tostring(core, xml_declaration=True, encoding='UTF-8', standalone=True)
        zout.writestr(item, data)
    zout.close()
    print('wrote', dst)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
