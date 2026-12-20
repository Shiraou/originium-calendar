#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""数据源注册表。

新增数据源的步骤：
  1. 在本目录新建 <game>_<source>.py，写一个 CalendarProvider 子类
  2. 在下面 PROVIDERS 里加一行
  3. 在 config.json 的 games.<gameId>.providers 里按优先级列出它的 provider_id
"""

from .endfield_efcal import EndfieldEfCalProvider
from .endfield_akedata import EndfieldAkeDataProvider
from .arknights_biligame import ArknightsBiligameProvider
from .arknights_hypergryph import ArknightsHypergryphProvider

# provider_id -> 类
PROVIDERS = {
    EndfieldEfCalProvider.provider_id: EndfieldEfCalProvider,
    EndfieldAkeDataProvider.provider_id: EndfieldAkeDataProvider,
    ArknightsBiligameProvider.provider_id: ArknightsBiligameProvider,
    ArknightsHypergryphProvider.provider_id: ArknightsHypergryphProvider,
}


def build(provider_id: str):
    cls = PROVIDERS.get(provider_id)
    if not cls:
        raise KeyError(f"未注册的数据源：{provider_id}（可用：{', '.join(PROVIDERS)}）")
    return cls()


def registry_rows() -> list[dict]:
    return [{"providerId": pid, "gameId": cls.game_id, "displayName": cls.display_name}
            for pid, cls in PROVIDERS.items()]
