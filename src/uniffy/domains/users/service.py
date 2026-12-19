from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.users.handlers import UsersHandlers


class UsersServiceImpl(UsersHandlers):
    def __init__(
        self,
        storage: ObjectStorage,
        search_indexer: SearchIndexer,
        call_lifecycle: CallRevocationLifecycle,
    ) -> None:
        self.storage = storage
        self.search_indexer = search_indexer
        self.call_lifecycle = call_lifecycle
