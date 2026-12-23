# 【說明】project_models.py：規定前端可以送哪些欄位、格式和長度（Pydantic）。不符合時 API 不會執行，直接回 422。
# 常見寫法：Field(max_length=60) 限制長度；ge=1, le=99 表示 1 到 99；str | None 表示可以是文字或空值；Literal[...] 表示只能是列出的值。
"""Project codes, field rules and the request bodies that project_api.py accepts."""
import re
from datetime import date
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

# The API stores codes; the page turns them into words (W07 dictionary).
# 資料庫存英文代號，畫面顯示中文。
GENRES = {'card': '卡牌遊戲', 'board': '桌上遊戲', 'video': '電子遊戲'}
# Five stage keys, shown as three phases (web目錄/js/phases.js): 探索 → 原型迭代 (prototype and playtest) → 發佈.
STAGES = {'idea': '探索', 'prototype': '原型迭代', 'playtest': '原型迭代', 'production': '發佈準備中', 'done': '已發佈'}
PHASES = {'探索': ('idea',), '原型迭代': ('prototype', 'playtest'), '發佈': ('production', 'done')}
Genre = Literal['card', 'board', 'video']
Stage = Literal['idea', 'prototype', 'playtest', 'production', 'done']
NAME_CONTROL = re.compile(r'[\x00-\x1f\x7f]')
SUMMARY_CONTROL = re.compile(r'[\x00-\x08\x0b-\x1f\x7f]')  # line breaks and tabs are fine

# Fields kept in project_publications instead of projects: changing them never bumps the edit version.
PUBLICATION_FIELDS = ('is_public', 'tagline')


# 【說明】檢查單行文字：不能有換行或控制字元。
def single_line(value: str) -> str:
    if NAME_CONTROL.search(value):
        raise ValueError('control characters')
    return value


# 【說明】檢查多行文字：可以換行，但不能有其他控制字元。
def no_control_characters(value: str) -> str:
    if SUMMARY_CONTROL.search(value):
        raise ValueError('control characters')
    return value


# Shared field rules for create (POST) and edit (PATCH); whitespace is stripped before the length check.
# 把常用的規則取名，後面就能重複使用。Annotated 是「型別＋附加的規則」。
ProjectName = Annotated[str, Field(min_length=1, max_length=60), AfterValidator(single_line)]
ProjectSummary = Annotated[str, Field(max_length=300), AfterValidator(no_control_characters)]
ProjectTagline = Annotated[str, Field(max_length=80), AfterValidator(single_line)]
ProjectTag = Annotated[str, Field(min_length=1, max_length=12), AfterValidator(single_line)]
ProjectPlatform = Annotated[str, Field(max_length=40), AfterValidator(single_line)]
FileRef = Annotated[str, Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')]
# Project facts kept beside the project (需求 11、12、13、17): they do not change the project's version, so
# editing them never makes another tab's autosave conflict. Nullable ones can be cleared with null.
INFO_FIELDS = ('tags', 'players_min', 'players_max', 'play_minutes', 'age_min', 'platform', 'target_date',
               'archived', 'cover_file_id', 'columns')
NULLABLE_INFO = ('players_min', 'players_max', 'play_minutes', 'age_min', 'target_date', 'cover_file_id')


# 【說明】GDD 的五個內建章節：一句話概念、世界觀、核心玩法、規則、目標玩家。
class GDDInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    premise: str = Field(default='', max_length=2000)
    world: str = Field(default='', max_length=4000)
    gameplay: str = Field(default='', max_length=4000)
    mechanics: str = Field(default='', max_length=4000)
    audience: str = Field(default='', max_length=1000)


SectionKey = Annotated[str, Field(min_length=1, max_length=40, pattern=r'^[A-Za-z0-9_-]+$')]


# 【說明】自己新增的章節。
class GDDSection(BaseModel):
    """需求 35: a section of your own (e.g. 範例回合、常見問題), beside the built-in ones."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: SectionKey
    title: Annotated[str, Field(min_length=1, max_length=40)]
    text: str = Field(default='', max_length=8000)


# 【說明】名詞表的一列：名詞、說明、不要寫成什麼。
class GlossaryEntry(BaseModel):
    """需求 42: one game term, what it means, and the other words that should not be used for it."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    term: Annotated[str, Field(min_length=1, max_length=20)]
    definition: str = Field(default='', max_length=200)
    avoid: list[Annotated[str, Field(min_length=1, max_length=20)]] = Field(default_factory=list, max_length=5)


# 【說明】舊版頁面把任務和 GDD 一起送時的格式，留著相容用。
class TaskInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    title: str = Field(min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] = 'todo'
    stage: Stage | None = None
    due_date: date | None = None


# 【說明】儲存 GDD 時整包內容的格式。updated_at 是前端手上的版本，用來判斷有沒有衝突。
class WorkspaceInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    idea: str = Field(default='', max_length=2000)
    gdd: GDDInput = Field(default_factory=GDDInput)
    # 需求 35、38、42: own sections, the order and hidden built-ins, draft/done marks, and the glossary.
    sections: list[GDDSection] = Field(default_factory=list, max_length=30)
    order: list[SectionKey] = Field(default_factory=list, max_length=40)
    hidden: list[SectionKey] = Field(default_factory=list, max_length=10)
    section_status: dict[SectionKey, Literal['draft', 'done']] = Field(default_factory=dict, max_length=40)
    glossary: list[GlossaryEntry] = Field(default_factory=list, max_length=100)
    tasks: list[TaskInput] | None = Field(default=None, max_length=100)
    repository_url: str = Field(default='', max_length=300)
    branch: str = Field(default='main', min_length=1, max_length=80, pattern=r'^[A-Za-z0-9._/-]+$')
    updated_at: str | None = None

    # 【說明】程式碼倉庫網址只接受 GitHub、GitLab、Bitbucket（版本控制功能已停用）。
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


# 【說明】看板的一欄。自訂欄位已停用，現在固定用下面的 DEFAULT_COLUMNS。
class BoardColumn(BaseModel):
    """需求 55: a kanban column. Each one counts as to-do, doing or done; limit warns when too many tasks sit there."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: Annotated[str, Field(min_length=1, max_length=40, pattern=r'^[A-Za-z0-9_-]+$')]
    title: Annotated[str, Field(min_length=1, max_length=20), AfterValidator(single_line)]
    status: Literal['todo', 'doing', 'done']
    limit: int | None = Field(default=None, ge=1, le=100)


DEFAULT_COLUMNS = [{'id': 'todo', 'title': '待辦', 'status': 'todo', 'limit': None},
                   {'id': 'doing', 'title': '進行中', 'status': 'doing', 'limit': None},
                   {'id': 'done', 'title': '已完成', 'status': 'done', 'limit': None}]


# 【說明】最少人數不能比最多人數大。
def check_players(model):
    if model.players_min and model.players_max and model.players_min > model.players_max:
        raise ValueError('players_min must not be larger than players_max')
    return model


# 【說明】規定「建立專案」時，前端可以送哪些欄位。
# class 名稱(BaseModel)：繼承 Pydantic 的 BaseModel，就會自動檢查格式，不合就回 422。
# 寫法是「欄位名: 型別 = 預設值」，沒有預設值的就是必填。
class ProjectInput(BaseModel):
    # extra='forbid'：送了沒列在這裡的欄位就拒絕。停用的欄位（註解掉的）就是靠這行擋下。
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: ProjectName
    # Genre 只能是 card、board、video 其中一個。
    genre: Genre
    # stage: Stage = 'idea'  # 【停用】階段
    # summary: ProjectSummary = ''  # 【停用】簡介
    # is_public: bool = False  # 【停用】公開專案
    # tagline: ProjectTagline = ''  # 【停用】一句話介紹（公開）
    tags: list[ProjectTag] = Field(default_factory=list, max_length=5)
    # int | None：可以是整數，也可以沒有值；ge 是最小值，le 是最大值。
    players_min: int | None = Field(default=None, ge=1, le=99)
    players_max: int | None = Field(default=None, ge=1, le=99)
    play_minutes: int | None = Field(default=None, ge=1, le=1440)
    # age_min: int | None = Field(default=None, ge=0, le=99)  # 【停用】建議年齡
    platform: ProjectPlatform = ''
    # target_date: date | None = None  # 【停用】目標完成日
    template: bool = False   # 需求 14: start with the genre's GDD prompts and first tasks

    # 全部欄位都檢查完之後，再執行這個函式：最少人數不能大於最多人數。
    # 【說明】所有欄位都檢查完後（mode='after'）才執行，因為要比較兩個欄位。
    @model_validator(mode='after')
    def players_in_order(self):
        return check_players(self)


# 【說明】修改專案（PATCH）時的欄位。全部都有預設值，所以只要送有改的欄位。
class ProjectUpdate(BaseModel):
    """PATCH: send only the fields that change, e.g. {"stage": "playtest"}."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: ProjectName | None = None
    genre: Genre | None = None
    # stage: Stage | None = None  # 【停用】階段
    # summary: ProjectSummary | None = None  # 【停用】簡介
    # is_public: bool | None = None  # 【停用】公開專案
    # tagline: ProjectTagline | None = None  # 【停用】一句話介紹（公開）
    tags: list[ProjectTag] | None = Field(default=None, max_length=5)
    players_min: int | None = Field(default=None, ge=1, le=99)
    players_max: int | None = Field(default=None, ge=1, le=99)
    play_minutes: int | None = Field(default=None, ge=1, le=1440)
    # age_min: int | None = Field(default=None, ge=0, le=99)  # 【停用】建議年齡
    platform: ProjectPlatform | None = None
    # target_date: date | None = None  # 【停用】目標完成日
    archived: bool | None = None
    # cover_file_id: FileRef | None = None  # 【停用】封面
    # columns: list[BoardColumn] | None = Field(default=None, min_length=1, max_length=8)  # 【停用】看板欄位設定
    updated_at: str | None = None
    reason: str = Field(default='', max_length=200)

    # 【說明】至少要改一個欄位。exclude_unset=True：只看前端真的有送來的。
    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at', 'reason'})
        if not changes or any(value is None for field, value in changes.items() if field not in NULLABLE_INFO):
            raise ValueError('send at least one field, and no null values')
        return check_players(self)


# 【說明】切換階段的格式（這個功能已停用）。
class StageChange(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    stage: Stage
    updated_at: str = Field(min_length=1)
    reason: str = Field(default='', max_length=200)


# 【說明】檢查網址：要是 http／https，而且不能夾帶帳號密碼。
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


# 【說明】任務的參考網址（這個功能已停用）。
class TaskLink(BaseModel):
    """需求 46: a reference on a task, e.g. a rule from another game or a Figma page."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: TaskLinkTitle = ''
    url: TaskLinkUrl


# 需求 49–59: what a task can carry besides its title, stage and date.
ShortText = Annotated[str, Field(min_length=1, max_length=120), AfterValidator(single_line)]
TaskLabel = Annotated[str, Field(min_length=1, max_length=12), AfterValidator(single_line)]
TaskRefId = Annotated[str, Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')]
Priority = Literal['', 'low', 'medium', 'high']
Recurrence = Literal['', 'weekly', 'biweekly', 'monthly']
ColumnId = Annotated[str, Field(max_length=40, pattern=r'^[A-Za-z0-9_-]*$')]


# 【說明】任務檢查清單的一項（這個功能已停用）。
class ChecklistItem(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    text: ShortText
    done: bool = False


# 【說明】任務引用 GDD 章節或卡牌（這個功能已停用）。
class TaskRef(BaseModel):
    """需求 46: a task can point at a GDD section or a canvas node of the same project."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    type: Literal['gdd', 'node', 'card']
    key: Annotated[str, Field(min_length=1, max_length=40, pattern=r'^[A-Za-z0-9_-]+$')] | None = None
    work_id: TaskRefId | None = None
    node_id: TaskRefId | None = None
    text: Annotated[str, Field(max_length=120), AfterValidator(single_line)] = ''

    # 【說明】引用的種類不同，必填的欄位也不同。
    @model_validator(mode='after')
    def complete(self):
        if (self.type == 'gdd' and not self.key) or (self.type == 'node' and not (self.work_id and self.node_id)) or (self.type == 'card' and not self.work_id):
            raise ValueError('a gdd ref needs key; a node ref needs work_id and node_id; a card ref needs work_id')
        return self


# 【說明】新增和修改任務共用的欄位，讓下面兩個 class 繼承，不用寫兩次。
class TaskExtras(BaseModel):
    # checklist: list[ChecklistItem] | None = Field(default=None, max_length=30)  # 【停用】檢查清單
    labels: list[TaskLabel] | None = Field(default=None, max_length=5)
    # priority: Priority | None = None  # 【停用】優先順序
    # assignee: Annotated[str, Field(max_length=30), AfterValidator(single_line)] | None = None  # 【停用】負責人
    # estimate_minutes: int | None = Field(default=None, ge=1, le=100000)  # 【停用】預估時間
    # spent_minutes: int | None = Field(default=None, ge=0, le=100000)  # 【停用】已花時間
    column_id: ColumnId | None = None
    archived: bool | None = None
    # blocked_by: list[TaskRefId] | None = Field(default=None, max_length=10)  # 【停用】先後任務
    # recurrence: Recurrence | None = None  # 【停用】重複
    position: float | None = Field(default=None, ge=-1e9, le=1e9)
    # refs: list[TaskRef] | None = Field(default=None, max_length=10)  # 【停用】引用
    issue_severity: Literal['', 'minor', 'major', 'blocking'] | None = None
    issue_frequency: Literal['', 'once', 'sometimes', 'often', 'always'] | None = None
    issue_reproduction: TaskDescription | None = None


# Extras that may be cleared with null; the others need a value when sent.
NULLABLE_TASK = ('due_date', 'estimate_minutes', 'spent_minutes', 'position')
JSON_TASK_FIELDS = ('checklist', 'labels', 'blocked_by', 'refs')


# 【說明】從 Trello、CSV 匯入的一個任務（匯入功能已停用）。
class ImportedTask(BaseModel):
    """需求 121: one task from a Trello board, a Notion database export or a CSV file (turned into this shape in the page)."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: str = Field(min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] = 'todo'
    due_date: date | None = None
    description: TaskDescription = ''
    labels: list[Annotated[str, Field(min_length=1, max_length=20)]] = Field(default_factory=list, max_length=8)


# 【說明】一次匯入多個任務（匯入功能已停用）。
class TaskImport(BaseModel):
    model_config = ConfigDict(extra='forbid')
    tasks: list[ImportedTask] = Field(min_length=1, max_length=100)
    updated_at: str = Field(min_length=1)


# 【說明】新增任務時可以送的欄位。括號裡的 TaskExtras 也有一些欄位，這裡會一起繼承過來。
class TaskCreate(TaskExtras):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    title: str = Field(min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] = 'todo'
    stage: Stage | None = None
    due_date: date | None = None
    description: TaskDescription = ''
    # links: list[TaskLink] = Field(default_factory=list, max_length=MAX_TASK_LINKS)  # 【停用】參考網址
    # Which playtest the task came from (需求 92); the playtest list is in playtest_api.py.
    playtest_id: str | None = Field(default=None, min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    playtest_decision: TaskDescription = ''
    updated_at: str = Field(min_length=1)


# 【說明】修改任務時可以送的欄位。幾乎都有預設值 None，因為 PATCH 只送要改的欄位。
class TaskUpdate(TaskExtras):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: str | None = Field(default=None, min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] | None = None
    stage: Stage | None = None
    due_date: date | None = None
    description: TaskDescription | None = None
    # links: list[TaskLink] | None = Field(default=None, max_length=MAX_TASK_LINKS)  # 【停用】參考網址
    # 沒有預設值，所以必填：前端要說明「我看到的是哪個版本」，用來檢查 409 衝突。
    updated_at: str = Field(min_length=1)

    # 【說明】至少要改一個欄位；只有到期日等少數欄位可以改成空值。
    @model_validator(mode='after')
    def changes_required(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at'})
        if not changes or any(value is None for key, value in changes.items() if key not in NULLABLE_TASK):
            raise ValueError('send at least one field, and no null values except due_date, times and position')
        return self


# 【說明】刪除任務時也要帶版本時間，避免刪到別的分頁剛改過的資料。
class TaskDelete(BaseModel):
    model_config = ConfigDict(extra='forbid')
    updated_at: str = Field(min_length=1)
