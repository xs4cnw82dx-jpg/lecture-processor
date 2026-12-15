"""One analysis of the selected Academy responses, shared by the workbook and its charts."""
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

from lecture_processor.domains.elearning import model, reporting
from lecture_processor.domains.elearning.workbook import Difference, _share, day


class Metrics:
    def __init__(self, reader, rows, presentation_times=None):
        self.reader = reader
        self.rows = rows
        self.meetings = reporting.meeting_summary(rows)
        self.live_selection = False
        self.meeting_numbers = {meeting['id']: n for n, meeting in enumerate(self.meetings, 1)}
        self.own = [row for row in rows if not row.get('meeting')]
        self.completed = sum(bool(row.get('completed')) for row in self.own)
        self.group_sizes = Counter(row.get('cohort') or 'default' for row in self.own)
        self.groups = []
        # Align the active time per group with the same visible route as the course total.
        if any(row.get('cohort') not in ('default', None, '') for row in rows):
            self.groups = [group for group in reporting.cohort_summary(reader.course, rows, {}, 0) if group['sessions']]
        self.weeks = defaultdict(Counter)
        for row in rows:
            stamp = row.get('started_at') or row.get('updated_at')
            if reporting.local_iso(stamp):
                week = self.weeks[reporting._monday(stamp)]
                week['participants'] += 1
                if row.get('meeting'):
                    week['live'] += 1
                else:
                    week['self'] += 1
                    week['completed'] += int(bool(row.get('completed')))
        self.steps = []
        self.step_numbers = {}
        self.station_steps = []
        route = reporting.route_steps(reporting.visible_modules(reader.course))
        for m, (module, steps) in enumerate(route, 1):
            ids = []
            self.station_steps.append(ids)
            for s, step in enumerate(steps, 1):
                sid = step['id']
                ids.append(sid)
                self.step_numbers[sid] = f'{m}.{s}'
                self.steps.append(dict(stepId=sid, stepTitle=step.get('title'), moduleTitle=module.get('title')))
        # Keep the same reach, drop-off, grades and quartiles as the on-screen report.
        blocks = {block['id']: {} for _, block, _ in reader.questions}
        self.summary, self.stations, room = reporting.course_metrics(reader.course, rows, self.steps, blocks, presentation_times)
        self.presentation_times = room.by_meeting
        self.meeting_seconds = {meeting: round(sum(times.values()), 3)
                                for meeting, times in self.presentation_times.items()}
        self.timed = bool(self.summary['timedSessions'])
        self.grades = any(s['gradedAnswers'] for s in self.steps)
        self.comments = any(s['comments'] for s in self.steps)

    def active_seconds(self, row):
        if row.get('meeting'):
            return 0
        return sum(seconds for sid, seconds in reporting.measured_seconds(row).items() if sid in self.step_numbers)

    def _background_filter(self, value):
        block_id, _, rest = value.partition(':')
        question_id, _, option_id = rest.partition(':')
        for _, block, _ in self.reader.questions:
            if block['type'] != 'profile_form' or block['id'] != block_id:
                continue
            data = block['data']
            questions = {q['id']: self.reader.label(q.get('label')) for q in data.get('questions', [])}
            for option in data.get('options', []):
                if option['id'] == option_id and option.get('question') == question_id and questions.get(question_id):
                    return questions[question_id] + ' · ' + self.reader.label(option.get('label'))
        return self.reader.t('workbook.summary.background')

    def filter_caption(self, args):
        """Describe applied filters in the author's language without publishing room codes."""
        if isinstance(args, str):
            return args
        labels = []
        meetings = set(filter(None, args.getlist('meeting')))
        for slug in dict.fromkeys(filter(None, args.getlist('cohort'))):
            if model.MEETING_ID_RE.fullmatch(slug):
                meetings.add(slug)
            else:
                labels.append(self.reader.t('workbook.summary.groupChoice', name=self.reader.group({'cohort': slug})))
        if len(labels) > 5:
            labels = [f"{self.reader.t('workbook.summary.groups')} ({len(labels)})"]
        self.live_selection = bool(meetings) or args.get('kind') == 'live'
        if meetings:
            labels.append(self.reader.t('workbook.summary.meetingChoice', count=len(meetings)))
        if args.get('kind') in ('live', 'self'):
            labels.append(self.reader.t('workbook.summary.onlyLive' if args['kind'] == 'live' else 'workbook.summary.onlySelf'))
        if args.get('answer'):
            labels.append(self._background_filter(args['answer']))
        if args.get('language'):
            labels.append(self.reader.t('workbook.summary.language', code=args['language'].upper()))
        dates = []
        for field, key in (('from', 'workbook.summary.from'), ('to', 'workbook.summary.to')):
            try:
                dates.append(self.reader.t(key, day=date.fromisoformat(args.get(field, '')).isoformat()))
            except ValueError:
                pass
        if dates:
            labels.extend(dates)
        elif args.get('days') in ('1', '7', '30', '90', 'quarter'):
            days = args['days']
            if days in ('1', 'quarter'):
                labels.append(self.reader.t('workbook.summary.today' if days == '1' else 'workbook.summary.quarter'))
            else:
                labels.append(self.reader.t('workbook.summary.days', count=int(days)))
        return '  ·  '.join(model.safe_text(part, 240) for part in labels)

    def sheets(self):
        visits = self.timed or any(step['reached'] for step in self.steps)
        journey_note = 'workbook.summary.journeyNote' if self.timed else 'workbook.summary.visitsNote'
        for key, note, lines, freeze in (
            ('workbook.summary.groups', 'workbook.summary.groupsNote', self._groups() if self.groups else None, 'B2'),
            ('workbook.summary.meetings', 'workbook.summary.meetingsNote', self._meetings() if self.meetings else None, 'B2'),
            ('workbook.summary.stations', 'workbook.summary.stationsNote', self._progress(self.stations, station=True), 'B2'),
            ('workbook.summary.steps', 'workbook.summary.stepsNote', self._progress(self.steps, station=False), 'C2'),
            ('workbook.summary.journey', journey_note, self._journey() if visits else None, 'B2'),
            ('workbook.presentation', 'workbook.presentationNote', self._presentations() if self.presentation_times else None, 'B2'),
            ('workbook.summary.weekly', 'workbook.summary.weeklyNote', self._weekly() if len(self.weeks) > 1 else None, 'B2'),
        ):
            if lines is not None:
                description = self.reader.t(note)
                if key == 'workbook.summary.meetings' and len(self.presentation_times) < len(self.meetings):
                    description += ' ' + self.reader.t('workbook.missingClock')
                if self.timed and key == 'workbook.summary.steps':
                    description += ' ' + self.reader.t('workbook.summary.timeNote')
                yield self.reader.t(key), lines, description, freeze

    @property
    def targets(self):
        return (self.reader.course.get('deliveryMode') != 'presentation' and not self.live_selection
                and (bool(self.own) or not self.rows))

    @property
    def presentation_plan(self):
        # A presenter's plan is independent of historical learner activity.
        return self.reader.course.get('deliveryMode') == 'presentation'

    @staticmethod
    def _difference(item):
        target = item.get('estimatedMinutes')
        return Difference(item['time']['median'] - 60 * target) if target and item['time'] else None

    @classmethod
    def _signed_clock(cls, item):
        # Negative Excel times show as ####. The sortable detail sheets keep signed numeric seconds.
        seconds = cls._difference(item)
        if seconds is None:
            return None
        minutes, remaining = divmod(abs(seconds), 60)
        sign = '+' if seconds > 0 else '−' if seconds < 0 else ''
        return f'{sign}{minutes}:{remaining:02}'

    def comparison(self):
        """One summary row per station, followed by its steps in report order."""
        keys = ['workbook.summary.nr', 'workbook.comparison.item']
        if self.rows:
            keys.append('workbook.summary.reached')
        if self.own:
            keys += ['workbook.comparison.continued', 'workbook.comparison.stopped']
        if self.timed:
            keys += ['workbook.comparison.active', 'workbook.summary.measured']
        if self.targets or self.presentation_plan:
            keys.append('workbook.comparison.planned' if self.presentation_plan else 'workbook.comparison.target')
            if self.timed and self.targets:
                keys.append('workbook.comparison.delta')
        if self.presentation_times:
            keys += ['workbook.comparison.presented', 'workbook.comparison.timedMeetings']
        if self.grades:
            keys.append('workbook.comparison.correct')
        if self.comments:
            keys.append('workbook.summary.comments')
        yield keys

        def line(number, item, station):
            title = item['moduleTitle' if station else 'stepTitle']
            fallback = self.reader.t('workbook.summary.station' if station else 'workbook.summary.step')
            values = [number, self.reader.label(title, fallback)]
            if self.rows:
                values.append(item['reached'])
            if self.own:
                values += [item['continued'], item['lost']]
            if self.timed:
                time = item['time']
                values += [timedelta(seconds=time['median']) if time else None, time['count'] if time else 0]
            if self.targets or self.presentation_plan:
                target = item.get('estimatedMinutes')
                values.append(timedelta(minutes=target) if target else None)
                if self.timed and self.targets:
                    values.append(self._signed_clock(item))
            if self.presentation_times:
                seconds = item['presentationSeconds']
                values += [timedelta(seconds=seconds) if seconds is not None else None, item['timedMeetings']]
            if self.grades:
                values.append(_share(item['correctAnswers'], item['gradedAnswers']) if item['gradedAnswers'] else None)
            if self.comments:
                values.append(item['comments'])
            return values

        steps = iter(self.steps)
        for n, (station, ids) in enumerate(zip(self.stations, self.station_steps), 1):
            yield line(str(n), station, True)
            for sid in ids:
                yield line(self.step_numbers[sid], next(steps), False)

    def _progress(self, items, *, station):
        planned = (self.targets or self.presentation_plan) and any(item.get('estimatedMinutes') for item in items)
        keys = ['workbook.summary.station'] if station else ['workbook.summary.station', 'workbook.summary.step']
        keys += ['workbook.summary.reached', 'workbook.summary.reachShare']
        if self.own and self.meetings:
            keys += ['workbook.summary.self', 'workbook.summary.live']
        if self.own:
            keys += ['workbook.summary.continued', 'workbook.summary.stopped', 'workbook.summary.stopShare']
        if self.grades:
            keys += ['workbook.summary.graded', 'workbook.summary.correct', 'workbook.summary.correctShare']
        if self.comments:
            keys += ['workbook.summary.comments']
        if planned:
            keys.append('workbook.summary.planned' if self.presentation_plan else 'workbook.summary.target')
            if self.timed and self.targets:
                keys.append('workbook.comparison.difference')
        if self.timed:
            keys += ['workbook.summary.measured', 'workbook.summary.median', 'workbook.summary.mean',
                     'workbook.summary.p25', 'workbook.summary.p75',
                     'workbook.activeTotal' if self.presentation_times else 'workbook.summary.total']
        if self.presentation_times:
            keys.append('workbook.presentedSeconds')
        yield [self.reader.t(key) for key in keys]
        for item in items:
            row = [self.reader.label(item['moduleTitle'], self.reader.t('workbook.summary.station'))]
            if not station:
                row.append(self.reader.label(item['stepTitle'], self.reader.t('workbook.summary.step')))
            reached, own = item['reached'], item['ownReached']
            row.extend([reached, _share(reached, len(self.rows)) if self.rows else ''])
            if self.own and self.meetings:
                row.extend([own, reached - own])
            if self.own:
                row.extend([item['continued'], item['lost'], _share(item['lost'], own) if own else ''])
            if self.grades:
                n, good = item['gradedAnswers'], item['correctAnswers']
                row.extend([n, good, _share(good, n) if n else ''])
            if self.comments:
                row.append(item['comments'])
            if planned:
                row.append(item.get('estimatedMinutes') or None)
                if self.timed and self.targets:
                    row.append(self._difference(item))
            if self.timed:
                q, total = item['time'], item['activeSecondsTotal']
                row.extend([q['count'], q['median'], round(total / q['count'], 1), q['p25'], q['p75'], total]
                           if q else [0, '', '', '', '', ''])
            if self.presentation_times:
                row.append(item['presentationSeconds'])
            yield row

    def _time_columns(self):
        for n, station in enumerate(self.stations, 1):
            label = self.reader.label(station['moduleTitle'], self.reader.t('workbook.summary.station'))
            yield f'{n}. {label} (s)'
        for step in self.steps:
            label = self.reader.label(step['stepTitle'], self.reader.t('workbook.summary.step'))
            yield f"{self.step_numbers[step['stepId']]} {label} (s)"

    def _time_cells(self, times):
        yield round(sum(times.get(sid, 0) for sid in self.step_numbers), 3) or ''
        for ids in self.station_steps:
            yield round(sum(times.get(sid, 0) for sid in ids), 3) or ''
        for sid in self.step_numbers:
            yield times.get(sid, '')

    def _journey(self):
        # Wide so a single participant adds one row even on a long route.
        header = [self.reader.t('workbook.summary.nr'), self.reader.t('workbook.summary.group'), self.reader.t('workbook.summary.visits')]
        if self.timed:
            header.append(self.reader.t('workbook.summary.seconds'))
            header.extend(self._time_columns())
        yield header
        for n, row in enumerate(self.rows, 1):
            visits = set(row.get('visitedStepIds') or [])
            line = [n, self.reader.group(row), ', '.join(code for sid, code in self.step_numbers.items() if sid in visits)]
            if self.timed:
                times = reporting.measured_seconds(row) if not row.get('meeting') else {}
                line.extend(self._time_cells(times))
            yield line

    def _presentations(self):
        t = self.reader.t
        yield [t('workbook.summary.meetingNr'), t('workbook.presentedSeconds'), *self._time_columns()]
        for meeting, number in self.meeting_numbers.items():
            times = self.presentation_times.get(meeting)
            if times:
                yield [number, *self._time_cells(times)]

    def _meetings(self):
        keys = ('workbook.summary.meetingNr', 'workbook.summary.date', 'workbook.summary.group',
                'workbook.summary.participants', 'workbook.summary.answered', 'workbook.summary.answeredShare')
        if self.presentation_times:
            keys += ('workbook.presentedSeconds',)
        yield [self.reader.t(key) for key in keys]
        for item in self.meetings:
            line = [self.meeting_numbers[item['id']], day(item['at']), self.reader.group({'cohort': item['group']}),
                    item['participants'], item['answered'], _share(item['answered'], item['participants'])]
            if self.presentation_times:
                line.append(self.meeting_seconds.get(item['id']))
            yield line

    def _groups(self):
        keys = ['workbook.summary.group', 'workbook.summary.participants']
        if self.meetings:
            keys += ['workbook.summary.meetings', 'workbook.summary.live']
        if self.own:
            keys += ['workbook.summary.self', 'workbook.summary.completed', 'workbook.summary.completion']
        if self.timed:
            keys += ['workbook.summary.median']
        ratings = {'avgClarity': 'workbook.summary.avgClarity', 'avgEngagement': 'workbook.summary.avgEngagement'}
        scores = [key for key in ratings if any(g[key] for g in self.groups)]
        yield [self.reader.t(key) for key in keys] + [self.reader.t(ratings[key]) for key in scores]
        for group in self.groups:
            own = self.group_sizes[group['slug']]
            row = [self.reader.group({'cohort': group['slug']}), group['sessions']]
            if self.meetings:
                row.extend([group['meetings'], group['sessions'] - own])
            if self.own:
                row.extend([own, group['completed'], _share(group['completed'], own) if own else ''])
            if self.timed:
                row.append(group['medianActiveSeconds'] or '')
            yield row + [group[key] or '' for key in scores]

    def _weekly(self):
        keys = ['workbook.summary.week', 'workbook.summary.participants']
        if self.meetings:
            keys.append('workbook.summary.live')
        if self.own:
            keys += ['workbook.summary.self', 'workbook.summary.completed', 'workbook.summary.completion']
        yield [self.reader.t(key) for key in keys]
        for monday, week in sorted(self.weeks.items()):
            row = [datetime.combine(monday, datetime.min.time()), week['participants']]
            if self.meetings:
                row.append(week['live'])
            if self.own:
                own = week['self']
                row.extend([own, week['completed'], _share(week['completed'], own) if own else ''])
            yield row
