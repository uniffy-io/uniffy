from enum import StrEnum
from typing import Literal

from pydantic import BaseModel

from uniffy.core import env


class LogLevel(StrEnum):
    DEBUG = "DEBUG"
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"


class LoggingConfig(BaseModel):
    app_name: str
    app_version: str
    console_log_level: LogLevel = LogLevel.INFO
    console_log_type: Literal["json", "console"] = "console"

    @classmethod
    def from_env(cls, app_name: str) -> LoggingConfig:
        return cls(
            app_name=app_name,
            app_version="0.1.0",
            console_log_level=env.text("UNIFFY_LOG_LEVEL", "info").upper(),
            console_log_type=env.text("UNIFFY_LOG_FORMAT", "console").lower(),
        )
