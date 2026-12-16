export function attendanceChoiceResult(outcome: string) {
    const messages: Record<string, string> = {
        opened: 'Lista obecności została otwarta.',
        room_in_use: 'Sala ma już aktywną listę. Możesz ponowić wybór po ustaniu konfliktu.',
        reopen_too_soon: 'Listę można ponownie otworzyć minutę po jej zamknięciu.',
        ambiguous_lesson: 'Nie udało się jednoznacznie przypisać odbicia do zajęć.',
    };
    return {
        status: outcome === 'opened' ? 200 : 409,
        body: { outcome, message: messages[outcome] ?? 'Nie udało się otworzyć wybranej listy.' },
    };
}
