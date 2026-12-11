"""The page of a /start link that no longer opens turns dark with the player's own dark palette."""

from tests.test_academy_design_tokens import BASE, CSS, _block


def test_the_learner_error_page_turns_dark_with_the_players_palette():
    player = _block(BASE, '.xped-surface-scope[data-xped-theme][data-learner-appearance="dark"]')
    error_page = _block(CSS / 'academy-learner-error.css', '.academy-learner-error-page')
    assert player
    assert error_page == player
