import ky, { type KyResponse, type AfterResponseHook, type NormalizedOptions } from 'ky';
import {
  createParser,
  type EventSourceParser
} from 'eventsource-parser';

export interface SSEOptions {
  onData: (data: string) => void;
  onEvent?: (event: any) => void;
  onCompleted?: (error?: Error) => void;
  onAborted?: () => void;
  onReconnectInterval?: (interval: number) => void;
}

export const createSSEHook = (options: SSEOptions): AfterResponseHook => {
  const hook: AfterResponseHook = async (request: Request, _options: NormalizedOptions, response: KyResponse) => {
    if (!response.ok || !response.body) {
      return;
    }

    let completed: boolean = false;
    const innerOnCompleted = (error?: Error): void => {
      if (completed) {
        return;
      }

      completed = true;
      options.onCompleted?.(error);
    };

    const isAborted: boolean = false;

    const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();

    const decoder: TextDecoder = new TextDecoder('utf8');

    const parser: EventSourceParser = createParser({
      onEvent: (event) => {
        if (event.data) {
          options.onEvent?.(event);
          const dataArray: string[] = event.data.split('\\ ');
          for (const data of dataArray) {
            options.onData(data);
          }
        }
      }
    });

    const read = (): void => {
      if (isAborted) {
        return;
      }

      reader.read().then((result: ReadableStreamReadResult<Uint8Array>) => {
        if (result.done) {
          innerOnCompleted();
          return;
        }

        parser.feed(decoder.decode(result.value, { stream: true }));

        read();
      }).catch(error => {
        if (request.signal.aborted) {
          options.onAborted?.();
          return;
        }

        innerOnCompleted(error as Error);
      });
    };

    read();

    return response;
  };

  return hook;
};

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  id?: string;
}

export interface ChatStreamOptions {
  endpoint: string;
  messages: ChatMessage[];
  apiId: string;
  onUpdate: (content: string) => void;
  onComplete: () => void;
  onError: (error: Error) => void;
  signal?: AbortSignal;
}

export const sendChatStream = async (options: ChatStreamOptions): Promise<void> => {
  const { messages, onUpdate, onComplete, onError, signal } = options;

  let currentContent = '';

  const sseHook = createSSEHook({
    onData: (data: string) => {
      try {
        const parsed = JSON.parse(data);
        if (parsed.choices?.[0]?.delta?.content) {
          currentContent += parsed.choices[0].delta.content;
          onUpdate(currentContent);
        }
      } catch {
        console.warn('Failed to parse SSE data:', data);
      }
    },
    onCompleted: (error?: Error) => {
      if (error) {
        onError(error);
      } else {
        onComplete();
      }
    },
    onAborted: () => {
      console.log('Stream aborted');
    }
  });

  try {
    await ky.post(options.endpoint, {
      json: {
        messages: messages.map(msg => ({
          role: msg.role,
          content: msg.content
        })),
        enable_thinking: false
      },
      headers: {
        'X-App-Id': options.apiId,
        'Content-Type': 'application/json'
      },
      signal,
      hooks: {
        afterResponse: [sseHook]
      }
    });
  }
  catch (error) {
    if (!signal?.aborted) {
      onError(error as Error);
    }
  }
};

// AI辅助函数：整理事件记录
export const summarizeEventRecord = async (
  originalContent: string,
  signal?: AbortSignal
): Promise<string> => {
  const APP_ID = import.meta.env.VITE_APP_ID;
  const endpoint = 'https://api-integrations.appmiaoda.com/app-7sreua731rep/api-2bk93oeO9NlE/v2/chat/completions';

  return new Promise((resolve, reject) => {
    let result = '';

    sendChatStream({
      endpoint,
      apiId: APP_ID,
      messages: [
        {
          role: 'system',
          content: '你是一个专业的事件记录助手。请将用户输入的事件进展内容整理成简洁清晰的要点记录，保留关键信息，去除冗余表达。输出应该是一段简洁的文字，不超过100字。'
        },
        {
          role: 'user',
          content: originalContent
        }
      ],
      onUpdate: (content: string) => {
        result = content;
      },
      onComplete: () => {
        resolve(result.trim());
      },
      onError: (error: Error) => {
        reject(error);
      },
      signal
    });
  });
};

// AI辅助函数：生成事件总结
export const generateEventSummary = async (
  eventTitle: string,
  records: Array<{ ai_summary: string; created_at: string }>,
  signal?: AbortSignal
): Promise<string> => {
  const APP_ID = import.meta.env.VITE_APP_ID;
  const endpoint = 'https://api-integrations.appmiaoda.com/app-7sreua731rep/api-2bk93oeO9NlE/v2/chat/completions';

  const recordsText = records
    .map((r, index) => `${index + 1}. [${new Date(r.created_at).toLocaleDateString()}] ${r.ai_summary}`)
    .join('\n');

  return new Promise((resolve, reject) => {
    let result = '';

    sendChatStream({
      endpoint,
      apiId: APP_ID,
      messages: [
        {
          role: 'system',
          content: '你是一个专业的事件记录助手。请根据事件标题和所有进展记录，生成一份完整的事件总结。总结应该包括：事件概述、主要进展、关键节点、最终结果。输出应该结构清晰，不超过300字。'
        },
        {
          role: 'user',
          content: `事件标题：${eventTitle}\n\n进展记录：\n${recordsText}`
        }
      ],
      onUpdate: (content: string) => {
        result = content;
      },
      onComplete: () => {
        resolve(result.trim());
      },
      onError: (error: Error) => {
        reject(error);
      },
      signal
    });
  });
};

// AI辅助函数：生成时间段总结
export interface PeriodEvent {
  title: string;
  description?: string;
  category: string;
  status: string;
  importance: number;
  created_at: string;
  updated_at: string;
  records: Array<{ ai_summary: string; created_at: string }>;
}

export const generatePeriodSummary = async (
  periodType: 'day' | 'week' | 'month' | 'year',
  startDate: string,
  endDate: string,
  events: PeriodEvent[],
  signal?: AbortSignal
): Promise<string> => {
  const APP_ID = import.meta.env.VITE_APP_ID;
  const endpoint = 'https://api-integrations.appmiaoda.com/app-7sreua731rep/api-2bk93oeO9NlE/v2/chat/completions';

  const periodNames = {
    day: '日',
    week: '周',
    month: '月',
    year: '年'
  };

  // 构建事件信息
  const eventsText = events.map((event, index) => {
    const recordsText = event.records
      .map(r => `  - ${r.ai_summary}`)
      .join('\n');
    
    const duration = Math.ceil(
      (new Date(event.updated_at).getTime() - new Date(event.created_at).getTime()) / (1000 * 60 * 60 * 24)
    );

    return `
${index + 1}. 【${event.title}】
   分类：${event.category}
   状态：${event.status === 'ongoing' ? '进行中' : '已闭环'}
   重要程度：${'⭐'.repeat(event.importance)}
   时间跨度：${duration}天
   ${event.description ? `简介：${event.description}` : ''}
   进展记录：
${recordsText || '   暂无进展记录'}
`;
  }).join('\n');

  const prompt = `请为${startDate}至${endDate}期间的事件生成一份简洁的${periodNames[periodType]}总结报告。

事件列表：
${eventsText}

请按照以下结构生成总结：

# ${periodNames[periodType]}总结报告

## 📊 总体概况
简要统计本期事件数量、完成情况、重要程度分布等关键数据。

## 📂 分类事件概览
按照事件分类进行归纳，每个分类下简要列出相关事件及其状态：

**[分类名称]**
- 事件1：[标题]（[状态]）- 简要描述
- 事件2：[标题]（[状态]）- 简要描述

（为每个分类重复上述格式）

## 💡 整体总结
对本期所有事件进行整体分析，包括：
- 主要成果和亮点
- 遇到的挑战
- 获得的经验和启示
- 下一步改进方向

请确保总结简洁明了、重点突出，每个事件的描述控制在一句话以内。`;

  return new Promise((resolve, reject) => {
    let result = '';

    sendChatStream({
      endpoint,
      apiId: APP_ID,
      messages: [
        {
          role: 'system',
          content: '你是一个专业的事件记录分析助手。请根据用户提供的事件信息，生成一份结构清晰、内容丰富、具有洞察力的总结报告。'
        },
        {
          role: 'user',
          content: prompt
        }
      ],
      onUpdate: (content: string) => {
        result = content;
      },
      onComplete: () => {
        resolve(result.trim());
      },
      onError: (error: Error) => {
        reject(error);
      },
      signal
    });
  });
};
