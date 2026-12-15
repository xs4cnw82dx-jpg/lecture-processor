"""Write styled Academy tables in one pass, within the export's cell budget."""
from datetime import datetime, timedelta
from itertools import chain, islice
from textwrap import wrap

from openpyxl.cell import Cell, WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.chart import BarChart, Reference
from openpyxl.chart.axis import ChartLines
from openpyxl.chart.label import DataLabelList
from openpyxl.chart.shapes import GraphicalProperties
from openpyxl.drawing.line import LineProperties
from openpyxl.formatting.rule import DataBarRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter, quote_sheetname
from openpyxl.worksheet.hyperlink import Hyperlink

from lecture_processor.domains.elearning.workbook import Difference, Share, _EXCEL_COLUMNS, _EXCEL_ROWS, _too_large


_NAVY = PatternFill('solid', fgColor='062940')
_MINT = PatternFill('solid', fgColor='EDF7F3')
_HEADER = Font(name='Calibri', size=11, bold=True, color='FFFFFF')
_LABEL = Font(name='Calibri', size=11, bold=True, color='075C4C')
_LINK = Font(name='Calibri', size=11, bold=True, underline='single', color='004F94')
_WRAPPED = Alignment(vertical='center', horizontal='left', wrap_text=True, indent=1)
_CENTER = Alignment(vertical='center', horizontal='center', wrap_text=True)
_RIGHT = Alignment(vertical='center', horizontal='right', indent=1, wrap_text=True)
_ACTIVE = PatternFill('solid', fgColor='005F99')
_LIVE = PatternFill('solid', fgColor='126550')
_TARGET = PatternFill('solid', fgColor='735500')
_STATION = PatternFill('solid', fgColor='D5F3E9')
_HEADING = Font(name='Calibri', size=11, bold=True, color='062940')
_STEP = Alignment(vertical='center', horizontal='left', wrap_text=True, indent=2)


def navigation(sheet, names):
    """Keep the useful results for this selection one click from the first sheet."""
    sheet.row_dimensions[3].height = 30
    for i, name in enumerate(names, 1):
        cell = sheet.cell(3, i, name)
        cell.font, cell.alignment = _LINK, _WRAPPED if i == 1 else _CENTER
        cell.hyperlink = Hyperlink(ref=cell.coordinate, location=f'{quote_sheetname(name)}!A1')


def chart_for(sheet, title, first, last, colors, categories):
    """Horizontal labels for short lists and compact columns for long course routes."""
    count = last - first
    chart = BarChart(gapWidth=65 if len(colors) == 1 else 90)
    chart.title = title
    chart.width, chart.height = 15.5, max(6.6, min(9, 5 + count * .65))
    chart.y_axis.scaling.min = 0
    chart.y_axis.majorGridlines = ChartLines(spPr=GraphicalProperties(ln=LineProperties(solidFill='DCE7E2', w=8500)))
    if count <= 7:
        chart.type = 'bar'
        chart.x_axis.scaling.orientation = 'maxMin'
        chart.y_axis.crosses = 'max'
        if len(colors) == 1:
            chart.dataLabels = DataLabelList(showVal=True, showSerName=False, showCatName=False, showLegendKey=False,
                                            dLblPos='outEnd')
    else:
        chart.type = 'col'
    chart.add_data(Reference(sheet, min_col=2, max_col=1 + len(colors), min_row=first, max_row=last),
                   titles_from_data=True)
    chart.set_categories(Reference(sheet, min_col=categories, min_row=first + 1, max_row=last))
    if len(colors) == 1:
        chart.legend = None
    else:
        chart.legend.position = 'b'
    for series, color in zip(chart.series, colors):
        series.graphicalProperties.solidFill = color
        series.graphicalProperties.line.noFill = True
    return chart


def _height(line, widths, *, header=False):
    """Estimate wrapped lines, allowing room for the AutoFilter button in headers."""
    lines = 1
    for value, width in zip(line, widths):
        if isinstance(value, str):
            capacity = max(6, int(width * .92) - (6 if header else 4))
            if len(value) > capacity or '\n' in value:
                lines = max(lines, sum(max(1, len(wrap(part, width=capacity))) for part in value.split('\n')))
    return min(400, max(36 if header else 23, 16 * lines + 8))


def _cell(sheet, value):
    if isinstance(value, str):
        result = WriteOnlyCell(sheet, ILLEGAL_CHARACTERS_RE.sub('', value))
        result.data_type = 's'
        return result
    result = WriteOnlyCell(sheet, value)
    if isinstance(value, datetime):
        result.number_format = 'dd-mm-yyyy'
    elif isinstance(value, timedelta):
        result.number_format = clock_format(value)
    elif isinstance(value, Share):
        result.number_format = '0%'
    elif isinstance(value, Difference):
        result.number_format = '+0;-0;0'
    return result


def clock_format(value):
    # Show elapsed minutes beyond one hour, preserving very short measured intervals.
    return '[m]:ss.000' if value < timedelta(seconds=1) else '[m]:ss'


class Tables:
    def __init__(self, book, limit):
        self.book = book
        self.remaining = limit

    def charge(self, width, height=1):
        self.remaining -= width * height
        if self.remaining < 0 or width > _EXCEL_COLUMNS or height > _EXCEL_ROWS:
            raise _too_large()

    def fill(self, name, lines, *, empty='', freeze='A2', hidden=False, guide=False):
        """Omit unused tables entirely. Sample a bounded prefix before writing widths."""
        lines = iter(lines)
        headers = next(lines)
        width = len(headers)
        if width > _EXCEL_COLUMNS:
            raise _too_large()
        sample = list(islice(lines, min(198, max(1, 8192 // max(1, width)))))
        if not sample and not hidden:
            if not empty:
                return False
            sample = [[empty]]
        self.charge(width)
        sheet = self.book.create_sheet(name, index=1 if guide else None)
        if hidden:
            sheet.sheet_state = 'hidden'
        sheet.freeze_panes = freeze
        sheet.sheet_view.showGridLines = False
        sheet.sheet_properties.tabColor = '126550' if guide else '19746A'
        sheet.print_title_rows = '1:1'
        sheet.page_setup.orientation = 'landscape'
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.fitToWidth = max(1, (width + 9) // 10)
        sheet.page_setup.fitToHeight = 0

        widths = [min(46, max(13, len(str(label)) + 8)) for label in headers]
        alignments = [_WRAPPED] * width
        for line in sample:
            for i, value in enumerate(line):
                if isinstance(value, datetime):
                    alignments[i] = _CENTER
                elif isinstance(value, (int, float)):
                    alignments[i] = _RIGHT
                size = 12 if isinstance(value, datetime) else len(str(value))
                widths[i] = max(widths[i], min(46, size + 6))
        if guide:
            widths = [30, 94]
        for index, size in enumerate(widths, 1):
            sheet.column_dimensions[get_column_letter(index)].width = size

        sheet.row_dimensions[1].height = _height(headers, widths, header=True)
        title = [_cell(sheet, label) for label in headers]
        for heading, alignment in zip(title, alignments):
            heading.fill, heading.font, heading.alignment = _NAVY, _HEADER, alignment
        sheet.append(title)
        count = 1
        for line in chain(sample, lines):
            count += 1
            if count > _EXCEL_ROWS:
                raise _too_large()
            self.charge(len(line))
            values = []
            if not hidden:
                sheet.row_dimensions[count].height = _height(line, widths)
            for i, value in enumerate(line):
                cell = _cell(sheet, value)
                if not hidden:
                    if count % 2 == 0:
                        cell.fill = _MINT
                    cell.alignment = _WRAPPED if isinstance(value, str) else _CENTER if isinstance(value, datetime) else _RIGHT
                    if guide and i == 0:
                        if value in self.book.sheetnames:
                            cell.hyperlink = Hyperlink(ref=f'A{count}', location=f'{quote_sheetname(value)}!A1')
                            cell.font = _LINK
                        else:
                            cell.font = _LABEL
                values.append(cell)
            sheet.append(values)
        if not guide:
            sheet.auto_filter.ref = f'A1:{get_column_letter(width)}{count}'
        return True

    def comparison(self, metrics):
        """Use Excel outlines for the report hierarchy. Sorting would detach steps from stations."""
        t = metrics.reader.t
        rows = metrics.comparison()
        keys = next(rows)
        height = 1 + len(metrics.stations) + len(metrics.steps)
        self.charge(len(keys), height)
        sheet = self.book.create_sheet(t('workbook.comparison'))
        sheet.sheet_view.showGridLines = False
        sheet.sheet_properties.outlinePr.summaryBelow = False
        sheet.sheet_properties.tabColor = '007ACC'
        sheet.freeze_panes = 'C2'
        sheet.print_title_rows = '1:1'
        sheet.page_setup.orientation = 'landscape'
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.fitToWidth = 1
        sheet.page_setup.fitToHeight = 0
        widths = [9, 38] + [max(11, min(19, len(t(key)) + 3)) for key in keys[2:]]
        colors = {'workbook.comparison.active': _ACTIVE, 'workbook.summary.measured': _ACTIVE,
                  'workbook.comparison.target': _TARGET, 'workbook.comparison.delta': _TARGET, 'workbook.comparison.planned': _TARGET,
                  'workbook.comparison.presented': _LIVE, 'workbook.comparison.timedMeetings': _LIVE}
        # Excel stores durations in days. Active time and target use the same scale, the room clock its own.
        maximum = 0
        for item in chain(metrics.stations, metrics.steps):
            maximum = max(maximum, (item['time'] or {}).get('median', 0))
            if metrics.targets:
                maximum = max(maximum, (item.get('estimatedMinutes') or 0) * 60)
        scale = maximum / 86400
        bars = {'workbook.comparison.active': ('B4DDF6', scale), 'workbook.comparison.presented': ('95DBBD', None),
                'workbook.comparison.target': ('F7DE8C', scale), 'workbook.comparison.planned': ('F7DE8C', None)}
        headers = []
        for i, key in enumerate(keys, 1):
            column = get_column_letter(i)
            sheet.column_dimensions[column].width = widths[i - 1]
            head = _cell(sheet, t(key))
            head.fill, head.font, head.alignment = colors.get(key, _NAVY), _HEADER, _WRAPPED if i == 2 else _CENTER
            headers.append(head)
            if key in bars:
                color, limit = bars[key]
                sheet.conditional_formatting.add(f'{column}2:{column}{height}', DataBarRule(
                    start_type='num', start_value=0, end_type='num' if limit else 'max', end_value=limit,
                    color=color, showValue=True))
        sheet.row_dimensions[1].height = 52
        sheet.append(headers)
        for index, row in enumerate(rows, 2):
            step = '.' in row[0]
            dim = sheet.row_dimensions[index]
            dim.outlineLevel = int(step)
            dim.height = max(25 if step else 32, _height(row, widths))
            cells = []
            for i, value in enumerate(row):
                cell = _cell(sheet, value)
                if not step:
                    cell.fill, cell.font = _STATION, _HEADING
                if i == 1:
                    cell.alignment = _STEP if step else _WRAPPED
                else:
                    cell.alignment = _CENTER if i == 0 else _RIGHT
                cells.append(cell)
            sheet.append(cells)

    def summary(self, source):
        """Build the small chart page with cell references, then stream it like the tables."""
        self.charge(source.max_column, source.max_row)
        target = self.book.create_sheet(source.title)
        target.merged_cells = source.merged_cells
        target.views = source.views
        target.sheet_properties = source.sheet_properties
        target.sheet_properties.tabColor = '062940'
        target.page_setup.orientation = 'landscape'
        target.sheet_properties.pageSetUpPr.fitToPage = True
        target.page_setup.fitToWidth = 1
        target.page_setup.fitToHeight = 0
        for key, dim in source.column_dimensions.items():
            target.column_dimensions[key].width = dim.width
        for key, dim in source.row_dimensions.items():
            target.row_dimensions[key].height = dim.height
        for chart in source._charts:
            target.add_chart(chart)
        for line in source.rows:
            cells = [c if isinstance(c, Cell) else None for c in line]
            for cell in cells:
                if cell is not None:
                    # The writer records internal links on the cell's owning sheet.
                    cell.parent = target
            target.append(cells)
