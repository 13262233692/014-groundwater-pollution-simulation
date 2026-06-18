/**
 * Kafka模拟实现
 * 使用Node.js原生EventEmitter模拟Kafka消息队列
 * 支持的topics: pollution-data, monitoring-alerts, simulation-events
 */

const EventEmitter = require('events');
const { v4: uuidv4 } = require('uuid');

// 全局事件总线，模拟Kafka集群
const globalEventBus = new EventEmitter();
// 允许最大监听器数量
globalEventBus.setMaxListeners(100);

// 消息存储，用于持久化和回溯
const messageStorage = {
  'pollution-data': [],
  'monitoring-alerts': [],
  'simulation-events': []
};

// 支持的topics列表
const VALID_TOPICS = ['pollution-data', 'monitoring-alerts', 'simulation-events'];

/**
 * 验证topic是否合法
 * @param {string} topic - 主题名称
 * @returns {boolean}
 */
function validateTopic(topic) {
  return VALID_TOPICS.includes(topic);
}

/**
 * Producer类 - 生产者
 * 负责向指定topic发送消息
 */
class Producer {
  constructor(config = {}) {
    // 生产者配置
    this.config = {
      clientId: config.clientId || `producer-${uuidv4()}`,
      acks: config.acks || 1,
      ...config
    };
    this.connected = false;
  }

  /**
   * 连接到Kafka集群（模拟）
   */
  async connect() {
    this.connected = true;
    console.log(`[Kafka Producer] ${this.config.clientId} 已连接`);
    return true;
  }

  /**
   * 断开连接（模拟）
   */
  async disconnect() {
    this.connected = false;
    console.log(`[Kafka Producer] ${this.config.clientId} 已断开`);
    return true;
  }

  /**
   * 发送消息到指定topic
   * @param {Object} params - 参数
   * @param {string} params.topic - 主题
   * @param {Array<Object>} params.messages - 消息数组 [{key, value}]
   */
  async send({ topic, messages }) {
    if (!this.connected) {
      throw new Error('生产者未连接');
    }

    if (!validateTopic(topic)) {
      throw new Error(`不支持的topic: ${topic}，支持的topics: ${VALID_TOPICS.join(', ')}`);
    }

    const results = [];

    for (const msg of messages) {
      // 构建完整的消息对象
      const message = {
        offset: messageStorage[topic].length,
        partition: 0,
        key: msg.key || uuidv4(),
        value: typeof msg.value === 'object' ? JSON.stringify(msg.value) : msg.value,
        timestamp: Date.now(),
        headers: msg.headers || {}
      };

      // 存储消息
      messageStorage[topic].push(message);

      // 通过事件总线发布消息
      setImmediate(() => {
        globalEventBus.emit(`message:${topic}`, message);
      });

      results.push(message);
    }

    return results;
  }
}

/**
 * Consumer类 - 消费者
 * 负责订阅指定topic并接收消息
 */
class Consumer {
  constructor(config = {}) {
    this.config = {
      groupId: config.groupId || `consumer-group-${uuidv4()}`,
      clientId: config.clientId || `consumer-${uuidv4()}`,
      ...config
    };
    this.connected = false;
    this.subscribedTopics = [];
    this.messageHandlers = new Map(); // topic -> handler function
    this.eventListeners = new Map(); // topic -> wrapped listener
  }

  /**
   * 连接到Kafka集群（模拟）
   */
  async connect() {
    this.connected = true;
    console.log(`[Kafka Consumer] ${this.config.clientId} (group: ${this.config.groupId}) 已连接`);
    return true;
  }

  /**
   * 断开连接（模拟）
   */
  async disconnect() {
    // 移除所有事件监听
    for (const [topic, listener] of this.eventListeners.entries()) {
      globalEventBus.off(`message:${topic}`, listener);
    }
    this.eventListeners.clear();
    this.subscribedTopics = [];
    this.messageHandlers.clear();
    this.connected = false;
    console.log(`[Kafka Consumer] ${this.config.clientId} 已断开`);
    return true;
  }

  /**
   * 订阅topic
   * @param {Object} params - 参数
   * @param {Array<string>} params.topics - 主题数组
   * @param {Function} params.fromBeginning - 是否从开始位置消费
   */
  async subscribe({ topics, fromBeginning = false }) {
    if (!this.connected) {
      throw new Error('消费者未连接');
    }

    for (const topic of topics) {
      if (!validateTopic(topic)) {
        console.warn(`[Kafka Consumer] 跳过不支持的topic: ${topic}`);
        continue;
      }

      if (this.subscribedTopics.includes(topic)) {
        console.warn(`[Kafka Consumer] 已经订阅了topic: ${topic}`);
        continue;
      }

      this.subscribedTopics.push(topic);

      // 如果需要从开头消费，先发送历史消息
      if (fromBeginning && messageStorage[topic].length > 0) {
        const historyMessages = [...messageStorage[topic]];
        setImmediate(() => {
          for (const msg of historyMessages) {
            this._deliverMessage(topic, msg);
          }
        });
      }

      console.log(`[Kafka Consumer] ${this.config.clientId} 订阅topic: ${topic}`);
    }

    return true;
  }

  /**
   * 注册消息处理函数
   * @param {Function} eachMessage - 每条消息的处理函数 ({topic, partition, message}) => {}
   */
  async run({ eachMessage }) {
    if (!this.connected) {
      throw new Error('消费者未连接');
    }

    if (!eachMessage || typeof eachMessage !== 'function') {
      throw new Error('必须提供有效的eachMessage处理函数');
    }

    // 为每个已订阅的topic注册事件监听
    for (const topic of this.subscribedTopics) {
      // 包装listener函数
      const listener = (message) => {
        this._deliverMessage(topic, message, eachMessage);
      };

      this.eventListeners.set(topic, listener);
      this.messageHandlers.set(topic, eachMessage);
      globalEventBus.on(`message:${topic}`, listener);
    }

    console.log(`[Kafka Consumer] ${this.config.clientId} 开始消费，已订阅: ${this.subscribedTopics.join(', ')}`);
    return true;
  }

  /**
   * 内部方法：投递消息到处理函数
   */
  _deliverMessage(topic, message, handler) {
    try {
      const parsedMessage = {
        ...message,
        value: this._tryParseJSON(message.value)
      };

      const eachHandler = handler || this.messageHandlers.get(topic);
      if (eachHandler) {
        eachHandler({
          topic,
          partition: message.partition,
          message: parsedMessage
        });
      }
    } catch (err) {
      console.error(`[Kafka Consumer] 处理消息失败 - topic: ${topic}, error:`, err.message);
    }
  }

  /**
   * 尝试解析JSON字符串，失败则返回原值
   */
  _tryParseJSON(str) {
    try {
      return JSON.parse(str);
    } catch {
      return str;
    }
  }

  /**
   * 暂停消费
   */
  pause(topics) {
    const targetTopics = topics || this.subscribedTopics;
    for (const topic of targetTopics) {
      const listener = this.eventListeners.get(topic);
      if (listener) {
        globalEventBus.off(`message:${topic}`, listener);
        console.log(`[Kafka Consumer] 暂停消费topic: ${topic}`);
      }
    }
  }

  /**
   * 恢复消费
   */
  resume(topics) {
    const targetTopics = topics || this.subscribedTopics;
    for (const topic of targetTopics) {
      const listener = this.eventListeners.get(topic);
      const handler = this.messageHandlers.get(topic);
      if (listener && handler) {
        globalEventBus.on(`message:${topic}`, listener);
        console.log(`[Kafka Consumer] 恢复消费topic: ${topic}`);
      }
    }
  }
}

/**
 * Kafka类 - 模拟Kafka客户端入口
 */
class Kafka {
  constructor(config = {}) {
    this.config = {
      brokers: config.brokers || ['localhost:9092'],
      clientId: config.clientId || `kafka-client-${uuidv4()}`,
      ...config
    };
  }

  /**
   * 创建生产者实例
   */
  producer(config = {}) {
    return new Producer({
      ...config,
      clientId: config.clientId || `${this.config.clientId}-producer`
    });
  }

  /**
   * 创建消费者实例
   */
  consumer(config = {}) {
    return new Consumer({
      ...config,
      clientId: config.clientId || `${this.config.clientId}-consumer`,
      groupId: config.groupId || `${this.config.clientId}-group`
    });
  }

  /**
   * 获取可用topics列表
   */
  static getAvailableTopics() {
    return [...VALID_TOPICS];
  }

  /**
   * 获取指定topic的消息数量
   */
  static getTopicMessageCount(topic) {
    if (!validateTopic(topic)) return 0;
    return messageStorage[topic].length;
  }
}

// 导出模块
module.exports = {
  Kafka,
  Producer,
  Consumer,
  // 便捷方法：直接获取全局实例
  createKafka: (config) => new Kafka(config),
  // 支持的topics
  TOPICS: {
    POLLUTION_DATA: 'pollution-data',
    MONITORING_ALERTS: 'monitoring-alerts',
    SIMULATION_EVENTS: 'simulation-events'
  }
};
