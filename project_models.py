"""Project codes, field rules and the request bodies that project_api.py accepts."""
import re
from datetime import date
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

# The API stores codes; the page turns them into words (W07 dictionary).
GENRES = {'card': '卡牌遊戲', 'board': '桌上遊戲', 'video': '電子遊戲'}
STAGES = {'idea': '構想', 'prototype': '原型', 'playtest': '試玩測試', 'production': '製作', 'done': '完成'}
Genre = Literal['card', 'board', 'video']
Stage = Literal['idea', 'prototype', 'playtest', 'production', 'done']
NAME_CONTROL = re.compile(r'[\x00-\x1f\x7f]')
SUMMARY_CONTROL = re.compile(r'[\x00-\x08\x0b-\x1f\x7f]')  # line breaks and tabs are fine
# Fields kept in project_publications instead of projects: changing them never bumps the edit version.
PUBLICATION_FIELDS = ('is_public', 'tagline')


def single_line(value: str) -> str:
    if NAME_CONTROL.search(value):
        raise ValueError('control characters')
    return value


def no_control_characters(value: str) -> str:
    if SUMMARY_CONTROL.search(value):
        raise ValueError('control characters')
    return value


# Shared field rules for create (POST) and edit (PATCH); whitespace is stripped before the length check.
ProjectName = Annotated[str, Field(min_length=1, max_length=60), AfterValidator(single_line)]
ProjectSummary = Annotated[str, Field(max_length=300), AfterValidator(no_control_characters)]
ProjectTagline = Annotated[str, Field(max_length=80), AfterValidator(single_line)]


class GDDInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    premise: str = Field(default='', max_length=2000)
    world: str = Field(default='', max_length=4000)
    gameplay: str = Field(default='', max_length=4000)
    mechanics: str = Field(default='', max_length=4000)
    audience: str = Field(default='', max_length=1000)


class TaskInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    title: str = Field(min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] = 'todo'
    stage: Stage | None = None
    due_date: date | None = None


class WorkspaceInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    idea: str = Field(default='', max_length=2000)
    gdd: GDDInput = Field(default_factory=GDDInput)
    tasks: list[TaskInput] | None = Field(default=None, max_length=100)
    repository_url: str = Field(default='', max_length=300)
    branch: str = Field(default='main', min_length=1, max_length=80, pattern=r'^[A-Za-z0-9._/-]+$')
    updated_at: str | None = None

    @field_validator('repository_url')
    @classmethod
    def valid_repository_url(cls, value):
        if not value:
            return value
        from urllib.parse import urlparse
        parsed = urlparse(value)
        if (parsed.scheme != 'https' or parsed.hostname not in {'github.com', 'gitlab.com', 'bitbucket.org'}
                or parsed.username or parsed.password or not parsed.path.strip('/')):
            raise ValueError('repository must be a public HTTPS URL from GitHub, GitLab, or Bitbucket')
        return value.rstrip('/')


class ProjectInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: ProjectName
    genre: Genre
    stage: Stage = 'idea'
    summary: ProjectSummary = ''
    is_public: bool = False
    tagline: ProjectTagline = ''


class ProjectUpdate(BaseModel):
    """PATCH: send only the fields that change, e.g. {"stage": "playtest"}."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: ProjectName | None = None
    genre: Genre | None = None
    stage: Stage | None = None
    summary: ProjectSummary | None = None
    is_public: bool | None = None
    tagline: ProjectTagline | None = None
    updated_at: str | None = None
    reason: str = Field(default='', max_length=200)

    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at', 'reason'})
        if not changes or any(value is None for value in changes.values()):
            raise ValueError('send at least one field, and no null values')
        return self


class StageChange(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    stage: Stage
    updated_at: str = Field(min_length=1)
    reason: str = Field(default='', max_length=200)


def web_link(value: str) -> str:
    """A reference link on a task: an http(s) address with a host and no user name or password."""
    from urllib.parse import urlparse
    parsed = urlparse(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('links must be http or https addresses')
    return value


TaskDescription = Annotated[str, Field(max_length=2000), AfterValidator(no_control_characters)]
TaskLinkTitle = Annotated[str, Field(max_length=80), AfterValidator(single_line)]
TaskLinkUrl = Annotated[str, Field(min_length=1, max_length=500), AfterValidator(web_link)]
MAX_TASK_LINKS = 10


class TaskLink(BaseModel):
    """需求 46: a reference on a task, e.g. a rule from another game or a Figma page."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: TaskLinkTitle = ''
    url: TaskLinkUrl


class TaskCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    title: str = Field(min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] = 'todo'
    stage: Stage | None = None
    due_date: date | None = None
    description: TaskDescription = ''
    links: list[TaskLink] = Field(default_factory=list, max_length=MAX_TASK_LINKS)
    # Which playtest the task came from (需求 92); the playtest list is in playtest_api.py.
    playtest_id: str | None = Field(default=None, min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    updated_at: str = Field(min_length=1)


class TaskUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: str | None = Field(default=None, min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] | None = None
    stage: Stage | None = None
    due_date: date | None = None
    description: TaskDescription | None = None
    links: list[TaskLink] | None = Field(default=None, max_length=MAX_TASK_LINKS)
    updated_at: str = Field(min_length=1)

    @model_validator(mode='after')
    def changes_required(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at'})
        if not changes or any(value is None for key, value in changes.items() if key != 'due_date'):
            raise ValueError('send at least one field, and no null values except due_date')
        return self


class TaskDelete(BaseModel):
    model_config = ConfigDict(extra='forbid')
    updated_at: str = Field(min_length=1)
