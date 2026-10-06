export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      devices: {
        Row: {
          first_seen_at: string
          first_seen_by: string
          id: string
          shop_id: string
        }
        Insert: {
          first_seen_at?: string
          first_seen_by: string
          id: string
          shop_id: string
        }
        Update: {
          first_seen_at?: string
          first_seen_by?: string
          id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "devices_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      operation_conflicts: {
        Row: {
          attempt_count: number
          first_conflicting_hash: string
          last_attempt_actor: string
          last_attempt_at: string
          operation_id: string
          shop_id: string
        }
        Insert: {
          attempt_count?: number
          first_conflicting_hash: string
          last_attempt_actor: string
          last_attempt_at?: string
          operation_id: string
          shop_id: string
        }
        Update: {
          attempt_count?: number
          first_conflicting_hash?: string
          last_attempt_actor?: string
          last_attempt_at?: string
          operation_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_conflicts_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      operation_dependencies: {
        Row: {
          depends_on_operation_id: string
          operation_id: string
          shop_id: string
        }
        Insert: {
          depends_on_operation_id: string
          operation_id: string
          shop_id: string
        }
        Update: {
          depends_on_operation_id?: string
          operation_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_dependencies_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      operation_payloads: {
        Row: {
          operation_id: string
          payload: Json
          shop_id: string
        }
        Insert: {
          operation_id: string
          payload: Json
          shop_id: string
        }
        Update: {
          operation_id?: string
          payload?: Json
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_payloads_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      operation_types: {
        Row: {
          code: string
          max_payload_version: number
          min_payload_version: number
        }
        Insert: {
          code: string
          max_payload_version: number
          min_payload_version: number
        }
        Update: {
          code?: string
          max_payload_version?: number
          min_payload_version?: number
        }
        Relationships: []
      }
      operations: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          client_app_version: string | null
          client_created_at: string
          device_id: string
          envelope_version: number
          hash_version: number
          local_sequence: number
          operation_id: string
          operation_type: string
          payload_version: number
          processed_at: string | null
          received_at: string
          result_code: string | null
          result_metadata: Json
          semantic_hash: string
          shop_id: string
          shop_session_id: string
          state: string
          timezone: string
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          client_app_version?: string | null
          client_created_at: string
          device_id: string
          envelope_version: number
          hash_version: number
          local_sequence: number
          operation_id: string
          operation_type: string
          payload_version: number
          processed_at?: string | null
          received_at?: string
          result_code?: string | null
          result_metadata?: Json
          semantic_hash: string
          shop_id: string
          shop_session_id: string
          state: string
          timezone: string
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          actor_user_id?: string
          client_app_version?: string | null
          client_created_at?: string
          device_id?: string
          envelope_version?: number
          hash_version?: number
          local_sequence?: number
          operation_id?: string
          operation_type?: string
          payload_version?: number
          processed_at?: string | null
          received_at?: string
          result_code?: string | null
          result_metadata?: Json
          semantic_hash?: string
          shop_id?: string
          shop_session_id?: string
          state?: string
          timezone?: string
        }
        Relationships: [
          {
            foreignKeyName: "operations_operation_type_fkey"
            columns: ["operation_type"]
            isOneToOne: false
            referencedRelation: "operation_types"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "operations_shop_id_device_id_fkey"
            columns: ["shop_id", "device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "operations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      product_prices: {
        Row: {
          created_at: string
          created_by: string
          effective_from: string
          id: string
          price_cents: number
          product_id: string
          shop_id: string
          superseded_at: string | null
        }
        Insert: {
          created_at?: string
          created_by: string
          effective_from?: string
          id: string
          price_cents: number
          product_id: string
          shop_id: string
          superseded_at?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          effective_from?: string
          id?: string
          price_cents?: number
          product_id?: string
          shop_id?: string
          superseded_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
        ]
      }
      products: {
        Row: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        Insert: {
          created_at?: string
          created_by: string
          id: string
          is_active?: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at?: string
          updated_by: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          is_active?: boolean
          kind?: Database["public"]["Enums"]["product_kind"]
          name?: string
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"]
          shop_id?: string
          unit_code?: string
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      sale_lines: {
        Row: {
          id: string
          line_number: number
          line_total_cents: number
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          product_price_id: string | null
          quantity: number
          sale_id: string
          shop_id: string
          unit_code: string
          unit_price_cents: number
        }
        Insert: {
          id: string
          line_number: number
          line_total_cents: number
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          product_price_id?: string | null
          quantity: number
          sale_id: string
          shop_id: string
          unit_code: string
          unit_price_cents: number
        }
        Update: {
          id?: string
          line_number?: number
          line_total_cents?: number
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"]
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          product_name?: string
          product_price_id?: string | null
          quantity?: number
          sale_id?: string
          shop_id?: string
          unit_code?: string
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "sale_lines_price_provenance_fkey"
            columns: [
              "product_price_id",
              "product_id",
              "shop_id",
              "unit_price_cents",
            ]
            isOneToOne: false
            referencedRelation: "product_prices"
            referencedColumns: ["id", "product_id", "shop_id", "price_cents"]
          },
          {
            foreignKeyName: "sale_lines_product_snapshot_fkey"
            columns: [
              "product_id",
              "shop_id",
              "product_kind",
              "unit_code",
              "pricing_mode",
            ]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: [
              "id",
              "shop_id",
              "kind",
              "unit_code",
              "pricing_mode",
            ]
          },
          {
            foreignKeyName: "sale_lines_sale_fkey"
            columns: ["shop_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_read_view"
            referencedColumns: ["shop_id", "sale_id"]
          },
          {
            foreignKeyName: "sale_lines_sale_fkey"
            columns: ["shop_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "sale_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "sale_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      sales: {
        Row: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
          total_cents: number
        }
        Insert: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
          total_cents: number
        }
        Update: {
          actor_user_id?: string
          id?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
          total_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "sales_operation_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "sales_session_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "sales_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_memberships: {
        Row: {
          created_at: string
          id: string
          revoked_at: string | null
          role: Database["public"]["Enums"]["shop_role"]
          shop_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          revoked_at?: string | null
          role: Database["public"]["Enums"]["shop_role"]
          shop_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["shop_role"]
          shop_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_memberships_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_session_state_history: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          changed_at: string
          changed_by: string
          from_state: Database["public"]["Enums"]["shop_session_state"] | null
          id: string
          seq: number
          session_id: string
          shop_id: string
          to_state: Database["public"]["Enums"]["shop_session_state"]
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          changed_at?: string
          changed_by: string
          from_state?: Database["public"]["Enums"]["shop_session_state"] | null
          id?: string
          seq: number
          session_id: string
          shop_id: string
          to_state: Database["public"]["Enums"]["shop_session_state"]
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          changed_at?: string
          changed_by?: string
          from_state?: Database["public"]["Enums"]["shop_session_state"] | null
          id?: string
          seq?: number
          session_id?: string
          shop_id?: string
          to_state?: Database["public"]["Enums"]["shop_session_state"]
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_history_session_shop_fkey"
            columns: ["session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "shop_session_state_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_sessions: {
        Row: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        Insert: {
          business_date: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        Update: {
          business_date?: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          opened_at?: string
          opened_by?: string
          shop_id?: string
          state?: Database["public"]["Enums"]["shop_session_state"]
        }
        Relationships: [
          {
            foreignKeyName: "shop_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shops: {
        Row: {
          created_at: string
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      units: {
        Row: {
          code: string
          max_decimals: number
          name: string
        }
        Insert: {
          code: string
          max_decimals: number
          name: string
        }
        Update: {
          code?: string
          max_decimals?: number
          name?: string
        }
        Relationships: []
      }
    }
    Views: {
      sale_line_read_view: {
        Row: {
          line_id: string | null
          line_number: number | null
          line_total_cents: string | null
          pricing_mode: Database["public"]["Enums"]["pricing_mode"] | null
          product_id: string | null
          product_kind: Database["public"]["Enums"]["product_kind"] | null
          product_name: string | null
          product_price_id: string | null
          quantity_thousandths: string | null
          sale_id: string | null
          shop_id: string | null
          unit_code: string | null
          unit_price_cents: string | null
        }
        Insert: {
          line_id?: string | null
          line_number?: number | null
          line_total_cents?: never
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"] | null
          product_id?: string | null
          product_kind?: Database["public"]["Enums"]["product_kind"] | null
          product_name?: string | null
          product_price_id?: string | null
          quantity_thousandths?: never
          sale_id?: string | null
          shop_id?: string | null
          unit_code?: string | null
          unit_price_cents?: never
        }
        Update: {
          line_id?: string | null
          line_number?: number | null
          line_total_cents?: never
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"] | null
          product_id?: string | null
          product_kind?: Database["public"]["Enums"]["product_kind"] | null
          product_name?: string | null
          product_price_id?: string | null
          quantity_thousandths?: never
          sale_id?: string | null
          shop_id?: string | null
          unit_code?: string | null
          unit_price_cents?: never
        }
        Relationships: [
          {
            foreignKeyName: "sale_lines_product_snapshot_fkey"
            columns: [
              "product_id",
              "shop_id",
              "product_kind",
              "unit_code",
              "pricing_mode",
            ]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: [
              "id",
              "shop_id",
              "kind",
              "unit_code",
              "pricing_mode",
            ]
          },
          {
            foreignKeyName: "sale_lines_sale_fkey"
            columns: ["shop_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_read_view"
            referencedColumns: ["shop_id", "sale_id"]
          },
          {
            foreignKeyName: "sale_lines_sale_fkey"
            columns: ["shop_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "sale_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "sale_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      sale_read_view: {
        Row: {
          actor_user_id: string | null
          operation_id: string | null
          recorded_at: string | null
          sale_id: string | null
          shop_id: string | null
          shop_session_id: string | null
          total_cents: string | null
        }
        Insert: {
          actor_user_id?: string | null
          operation_id?: string | null
          recorded_at?: string | null
          sale_id?: string | null
          shop_id?: string | null
          shop_session_id?: string | null
          total_cents?: never
        }
        Update: {
          actor_user_id?: string | null
          operation_id?: string | null
          recorded_at?: string | null
          sale_id?: string | null
          shop_id?: string | null
          shop_session_id?: string | null
          total_cents?: never
        }
        Relationships: [
          {
            foreignKeyName: "sales_operation_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "sales_session_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "sales_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_catalogue_current: {
        Row: {
          is_active: boolean | null
          kind: Database["public"]["Enums"]["product_kind"] | null
          name: string | null
          price_cents: string | null
          price_effective_from: string | null
          price_id: string | null
          pricing_mode: Database["public"]["Enums"]["pricing_mode"] | null
          product_id: string | null
          shop_id: string | null
          unit_code: string | null
          unit_max_decimals: number | null
          unit_name: string | null
          updated_at: string | null
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_product_price_history: {
        Row: {
          created_at: string | null
          created_by: string | null
          effective_from: string | null
          id: string | null
          price_cents: string | null
          product_id: string | null
          shop_id: string | null
          superseded_at: string | null
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          effective_from?: string | null
          id?: string | null
          price_cents?: never
          product_id?: string | null
          shop_id?: string | null
          superseded_at?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          effective_from?: string | null
          id?: string | null
          price_cents?: never
          product_id?: string | null
          shop_id?: string | null
          superseded_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
        ]
      }
    }
    Functions: {
      activate_shop_session: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      begin_shop_closing: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      close_shop_session: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_product: {
        Args: {
          p_kind: Database["public"]["Enums"]["product_kind"]
          p_name: string
          p_price_cents: number
          p_price_id: string
          p_pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          p_product_id: string
          p_shop_id: string
          p_unit_code: string
        }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "products"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_sale: { Args: { p_envelope: Json }; Returns: Json }
      open_shop_session: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      rename_product: {
        Args: { p_name: string; p_product_id: string }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "products"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      resume_shop_trading: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      set_product_active: {
        Args: { p_is_active: boolean; p_product_id: string }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "products"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      set_product_price: {
        Args: {
          p_price_cents: number
          p_price_id: string
          p_product_id: string
        }
        Returns: {
          created_at: string
          created_by: string
          effective_from: string
          id: string
          price_cents: number
          product_id: string
          shop_id: string
          superseded_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "product_prices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
    }
    Enums: {
      pricing_mode: "fixed" | "entered_at_sale"
      product_kind: "physical" | "digital_service"
      shop_role: "owner" | "worker"
      shop_session_state: "open" | "active" | "closing" | "closed"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      pricing_mode: ["fixed", "entered_at_sale"],
      product_kind: ["physical", "digital_service"],
      shop_role: ["owner", "worker"],
      shop_session_state: ["open", "active", "closing", "closed"],
    },
  },
} as const
